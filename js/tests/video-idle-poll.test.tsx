// An idle video node runs no timer (#758).
//
// useVideoPlaybackSession polled its session at 5 Hz for as long as the node
// was mounted: with no session at all (a Proxy before its preview plays), and
// with a paused one whose status never changed. Every timer that fires marks
// the frame render-dirty (App::Update, TickTimers), so each poll was a full
// repaint of the board, and the Monitor's poll also set a fresh status object,
// a React render plus layout. Measured on fixtures/steam-showcase.mage
// (2 Proxies + 1 Monitor, nothing touched): 15 repaints a second and 44.7%
// CPU; six copies of that board, 85%.
//
// The poll now runs only while there is something to learn: a session that
// plays, or one whose status is still moving. Once a paused session's status
// holds still it stops, and any transport call or descriptor change wakes it.
// A session that has not landed a frame yet (opening, or media that is not on
// this machine) keeps checking, at a slow rate, so a late first frame still
// reaches the node.
//
// The test runs on a virtual clock that holds every timer scheduled after it
// is installed, whoever scheduled it, and fires them as the test moves time,
// so "zero fires in the window" is a claim about the whole mounted node, not
// about one implementation of the poll. The windows are the same as when they
// were wall-clock sleeps (16 s of them); now they take no time.

import React from "react"
import { describe, test, expect, mountWithProviders, mountTestHarness, flushAll, getText } from "./framework"
import { useVideoPlaybackSession } from "../src/node-graph"
import { Text, View } from "../src/components"

interface VirtualClock { fires: number; advance(ms: number): void; restore(): void }

/** Hold every timer scheduled from now on; `advance` fires the due ones in
 *  time order (and the ones they schedule, when due), flushing React after
 *  each as the app's loop would. Ids start far above any real timer's, so a
 *  clearTimeout after restore never cancels a real one. */
function virtualClock(): VirtualClock {
    const g = globalThis as unknown as Record<string, unknown>
    const saved = { setTimeout: g.setTimeout, clearTimeout: g.clearTimeout, setInterval: g.setInterval, clearInterval: g.clearInterval }
    let now = 0
    let nextId = 1_000_000_000
    let timers: { id: number; due: number; every: number; cb: () => void }[] = []
    const add = (every: boolean) => (cb: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
        const delay = Math.max(every ? 1 : 0, Number(ms) || 0)
        const id = nextId++
        timers.push({ id, due: now + delay, every: every ? delay : 0, cb: () => cb(...rest) })
        return id
    }
    const clear = (id: unknown) => { timers = timers.filter(t => t.id !== id) }
    g.setTimeout = add(false)
    g.setInterval = add(true)
    g.clearTimeout = clear
    g.clearInterval = clear
    const clock: VirtualClock = {
        fires: 0,
        advance: (ms: number) => {
            const end = now + ms
            for (;;) {
                let next: (typeof timers)[number] | undefined
                for (const t of timers) if (t.due <= end && (!next || t.due < next.due)) next = t
                if (!next) break
                now = next.due
                if (next.every) next.due += next.every
                else timers = timers.filter(t => t !== next)
                clock.fires++
                next.cb()
                flushAll()
            }
            now = end
            flushAll()
        },
        restore: () => { Object.assign(g, saved) },
    }
    return clock
}

interface FakeStatus { time: number; duration: number; playing: boolean; textureId: string; composeCount: number }
interface FakeVideo { status: FakeStatus; statusCalls: number; restore(): void }

/** A scripted engine: getStatus returns whatever the test set last. */
function fakeVideo(initial: FakeStatus): FakeVideo {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    const fake: FakeVideo = { status: { ...initial }, statusCalls: 0, restore: () => { Object.assign(v, saved) } }
    v.isAvailable = () => true
    v.createSession = () => "sess1"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.getStatus = () => { fake.statusCalls++; return { ...fake.status, width: 64, height: 36 } }
    v.seek = () => {}
    v.seekAndPlay = () => { fake.status = { ...fake.status, playing: true } }
    v.play = () => { fake.status = { ...fake.status, playing: true } }
    v.pause = () => { fake.status = { ...fake.status, playing: false } }
    v.setSessionVolume = () => {}
    v.setLooping = () => {}
    return fake
}

let probeRenders = 0
let probeTransport: ReturnType<typeof useVideoPlaybackSession>["transport"] | null = null

function Probe({ descriptor }: { descriptor: string | undefined }) {
    const s = useVideoPlaybackSession({ descriptor })
    probeRenders++
    probeTransport = s.transport
    return (
        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
            <Text testID="idle-poll-texture">{s.textureId ?? "none"}</Text>
            <Text testID="idle-poll-duration">{String(s.status?.duration ?? -1)}</Text>
        </View>
    )
}

const PAUSED: FakeStatus = { time: 0, duration: 2, playing: false, textureId: "tex1", composeCount: 1 }

/** Mount the probe on the clock, let mount-time one-shots and the settle run
 *  out, then count timer fires, status reads and renders over a quiet window. */
function idleWindow(clock: VirtualClock, fake: FakeVideo, descriptor: string | undefined, settleMs = 1500, windowMs = 1200) {
    probeRenders = 0
    mountWithProviders(<Probe descriptor={descriptor} />)
    flushAll()
    clock.advance(settleMs)
    const before = { fires: clock.fires, calls: fake.statusCalls, renders: probeRenders }
    clock.advance(windowMs)
    return {
        mountedPolls: before.calls,
        fires: clock.fires - before.fires,
        statusCalls: fake.statusCalls - before.calls,
        renders: probeRenders - before.renders,
    }
}

/** Run a test body on a fake engine and a virtual clock, then put both back. */
function onClock(initial: FakeStatus, body: (clock: VirtualClock, fake: FakeVideo) => void): void {
    const fake = fakeVideo(initial)
    const clock = virtualClock()
    try {
        body(clock, fake)
    } finally {
        mountTestHarness(null)
        clock.restore()
        fake.restore()
    }
}

describe("Video playback session: idle polling (#758)", () => {
    test("a node with no session (a Proxy before its preview) runs no timer", () => {
        onClock(PAUSED, (clock, fake) => {
            const r = idleWindow(clock, fake, undefined)
            expect(r.mountedPolls).toBe(0)
            expect(r.fires).toBe(0)
        })
    })

    test("a paused session whose status holds still stops polling and stops rendering", () => {
        onClock(PAUSED, (clock, fake) => {
            const r = idleWindow(clock, fake, "{\"desc\":1}")
            // Liveness: the session was created and read, and the probe shows it.
            expect(r.mountedPolls).toBeGreaterThan(0)
            expect(getText("idle-poll-texture")).toBe("tex1")
            expect(r.fires).toBe(0)
            expect(r.statusCalls).toBe(0)
            expect(r.renders).toBe(0)
        })
    })

    test("playing keeps polling; play through the transport wakes a settled poll", () => {
        onClock(PAUSED, (clock, fake) => {
            const r = idleWindow(clock, fake, "{\"desc\":1}")
            expect(r.statusCalls).toBe(0)
            const calls0 = fake.statusCalls
            // The Timeline (or the MCP transport tool) drives the Monitor
            // through this handle, never through the hook's own buttons.
            probeTransport!.play()
            clock.advance(1000)
            // 5 Hz while playing: about five reads a second.
            expect(fake.statusCalls - calls0).toBeGreaterThan(2)
            // Pause from the engine side (end of clip): the poll sees it,
            // then settles again.
            fake.status = { ...fake.status, playing: false, time: 2 }
            clock.advance(1500)
            const calls1 = fake.statusCalls
            const fires1 = clock.fires
            clock.advance(1000)
            expect(fake.statusCalls - calls1).toBe(0)
            expect(clock.fires - fires1).toBe(0)
        })
    })

    test("a session with no frame yet keeps checking slowly, so a late first frame still lands", () => {
        // Opening, or media that is not on this machine: nothing has composed.
        onClock({ time: 0, duration: 0, playing: false, textureId: "tex1", composeCount: 0 }, (clock, fake) => {
            const r = idleWindow(clock, fake, "{\"desc\":1}", 1500, 2000)
            // Slower than the 5 Hz playing rate (which would be ~10 reads here)...
            expect(r.statusCalls).toBeLessThan(5)
            // ...but still alive.
            expect(r.statusCalls).toBeGreaterThan(0)
            // The first frame lands with a resized texture and a known duration.
            fake.status = { time: 0, duration: 2, playing: false, textureId: "tex2", composeCount: 1 }
            clock.advance(1500)
            expect(getText("idle-poll-texture")).toBe("tex2")
            expect(getText("idle-poll-duration")).toBe("2")
        })
    })
})
