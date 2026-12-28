// AI Audio Generator in-body preview (audit M11): the take from the playback
// store, auditioned through its own video session. magerie.video stubbed, recorded.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountWithProviders, mountTestHarness, flushAll, click, getText, elementExists } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { AudioAuditionStrip } from "../src/node-graph/controls"
import { _resetAudioPeaksCacheForTests, _seedAudioPeaksForTests } from "../src/video/testing"
import { WAVEFORM_BINS } from "../src/node-graph/videoWaveform"

const NODE = "gen1"

const take = (path: string, duration: number) => JSON.stringify({
    schemaVersion: 2, width: 0, height: 0, fps: 30, duration,
    tracks: [{ clips: [{ sourceRef: { path, guid: path, hasAudio: true }, timelineStart: 0, duration, sourceIn: 0, speed: 1, kind: "audio", audioEnabled: true }] }],
})

function publish(store: PlaybackStore, descriptor: string | null): void {
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeVideoOutputs: descriptor ? new Map([[NODE, descriptor]]) : new Map(),
    }
    store.update(snap)
    flushAll()
}

/** Every text in the rendered tree (the waveform's states carry no testID). */
function allText(): string {
    const out: string[] = []
    const walk = (n: { children?: unknown[]; text?: string } | null | undefined): void => {
        if (!n) return
        if (typeof n.text === "string") out.push(n.text)
        for (const c of (n.children ?? []) as Array<{ children?: unknown[]; text?: string }>) walk(c)
    }
    walk(magerie.snapshotElementTree?.() as { children?: unknown[]; text?: string } | null)
    return out.join("\n")
}

describe("AudioAuditionStrip: audition a generated take (M11)", () => {
    const calls: string[] = []
    let status = { textureId: "", time: 0, duration: 2.5, playing: false }
    let sessions = 0
    let restore: () => void = () => {}
    let store: PlaybackStore

    beforeEach(() => {
        calls.length = 0
        sessions = 0
        status = { textureId: "", time: 0, duration: 2.5, playing: false }
        _resetAudioPeaksCacheForTests()
        const v = magerie.video as unknown as Record<string, unknown>
        const saved = { ...v }
        v.isAvailable = () => true
        v.capabilities = () => ({ playback: true })
        v.createSession = (json: string) => { sessions++; calls.push(`create ${(JSON.parse(json) as { duration: number }).duration}`); return `s${sessions}` }
        v.setSessionVolume = (id: string, vol: number) => { calls.push(`volume ${id} ${vol}`) }
        v.seekAndPlay = (id: string, t: number) => { calls.push(`seekAndPlay ${id} ${t}`) }
        v.play = (id: string) => { calls.push(`play ${id}`) }
        v.pause = (id: string) => { calls.push(`pause ${id}`) }
        v.destroySession = (id: string) => { calls.push(`destroy ${id}`) }
        v.getStatus = () => status
        v.audioPeaks = () => {}
        restore = () => { Object.assign(v, saved) }
        store = new PlaybackStore()
        mountWithProviders(<AudioAuditionStrip nodeId={NODE} playbackStore={store} />)
        flushAll()
    })
    afterEach(() => {
        // Unmount first, so the strip's teardown runs against the stubs.
        mountTestHarness(<View />)
        restore()
    })

    test("before a take: the placeholder, and nothing to press", () => {
        expect(getText(`audio-audition-placeholder-${NODE}`)).toBe("Generate to preview")
        expect(elementExists(`audio-audition-play-${NODE}`)).toBe(false)
    })

    test("a take shows its duration and waveform; play opens one audible session from 0, pause holds it, play resumes mid-clip", () => {
        // Peaks not in yet: the waveform says so.
        publish(store, take("pending.wav", 2.5))
        expect(allText()).toContain("Loading waveform...")
        // A take whose peaks are in draws them.
        _seedAudioPeaksForTests("a.wav", WAVEFORM_BINS, [0.2, 0.8, 0.5, 0.1])
        publish(store, take("a.wav", 2.5))
        expect(getText(`audio-audition-duration-${NODE}`)).toBe("2.5s")
        expect(allText()).not.toContain("Loading waveform...")

        click(`audio-audition-play-${NODE}`)
        expect(calls).toEqual(["create 2.5", "volume s1 1", "seekAndPlay s1 0"])

        status = { ...status, time: 1.2, playing: true }
        click(`audio-audition-play-${NODE}`)
        expect(calls.slice(3)).toEqual(["pause s1"])

        click(`audio-audition-play-${NODE}`)
        expect(calls.slice(4)).toEqual(["play s1"])
        expect(sessions).toBe(1)
    })

    test("a regenerate mid-audition stops the old take; unmount releases the live session", () => {
        publish(store, take("a.wav", 2.5))
        click(`audio-audition-play-${NODE}`)
        expect(calls).toEqual(["create 2.5", "volume s1 1", "seekAndPlay s1 0"])

        publish(store, take("b.wav", 4))
        expect(calls.slice(3)).toEqual(["destroy s1"])
        expect(getText(`audio-audition-duration-${NODE}`)).toBe("4.0s")

        click(`audio-audition-play-${NODE}`)
        expect(calls.slice(4)).toEqual(["create 4", "volume s2 1", "seekAndPlay s2 0"])

        mountTestHarness(<View />)
        expect(calls.slice(7)).toEqual(["destroy s2"])
    })
})
