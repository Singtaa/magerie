// In a demo take, what a video node shows of its session is fixed by the
// take's clock, not by how long the machine took per frame (#708).
//
// A take drives every session from its virtual clock
// (`magerie.video.setPlaybackClockMs`), so the frame a session shows is fixed
// by the shot. What the board SHOWS of that session's time - the Monitor's
// readout, and the Timeline playhead that follows the Monitor's published
// status - came from useVideoPlaybackSession's status poll, a 200 ms
// setTimeout chain. JS timers run on the virtual time the take advances AND
// on the real time every App::Update passes (App::AdvanceClock), and a take
// spends 40-70 ms of wall per frame, so the poll fired on frames that
// depended on how fast the machine rendered: the playhead stood still for a
// few frames, then jumped, at different frames in each take. #708's take 3
// had its playhead one frame off take 1 from Play on, with the picture
// matching.
//
// The engine here is scripted (its time is the take clock since play), so
// the case needs no media and no device: it runs a take's frame loop twice,
// with different real time per frame, and asks that the node showed the same
// time on every frame of both. The poll still runs at 5 Hz of take time, so
// the readout steps between polls, as it does on screen; what must not move
// is WHICH frames it steps on.

import React, { useSyncExternalStore } from "react"
import { describe, test, expect, mountWithProviders, mountTestHarness, flushAll, getText, wallSleep } from "./framework"
import { useVideoPlaybackSession } from "../src/node-graph"
import { Text, View } from "../src/components"

const FPS = 60
const FRAMES = 45
// Real ms spent on each frame, cycled: a fast machine, and a slow uneven one.
const FAST = [4]
const SLOW = [70, 47, 12, 70, 25]

interface FakeClockVideo { clockMs: number | null; restore(): void; time(): number }

/** A scripted engine on the playback clock: a session playing since clock c0
 *  at position p0 reads p0 + (clock - c0). */
function fakeClockVideo(): FakeClockVideo {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    let playing = false, anchorClock = 0, anchorPos = 0
    const fake: FakeClockVideo = {
        clockMs: null,
        restore: () => { Object.assign(v, saved) },
        time: () => {
            if (!playing || fake.clockMs === null) return anchorPos
            return anchorPos + (fake.clockMs - anchorClock) / 1000
        },
    }
    v.isAvailable = () => true
    v.createSession = () => "take-sess"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.setPlaybackClockMs = (ms: number | null) => { fake.clockMs = ms; return true }
    v.getStatus = () => ({ time: fake.time(), duration: 10, playing, textureId: "tex-take", composeCount: 1, width: 64, height: 36, clockPending: false })
    v.anyClockPending = () => false
    v.clockPendingSessions = () => []
    v.seek = (_: string, t: number) => { anchorPos = t; anchorClock = fake.clockMs ?? 0 }
    v.seekAndPlay = (_: string, t: number) => { anchorPos = t; anchorClock = fake.clockMs ?? 0; playing = true }
    v.play = () => { anchorPos = fake.time(); anchorClock = fake.clockMs ?? 0; playing = true }
    v.pause = () => { anchorPos = fake.time(); playing = false }
    v.setSessionVolume = () => {}
    v.setLooping = () => {}
    return fake
}

let probeTransport: ReturnType<typeof useVideoPlaybackSession>["transport"] | null = null

function Probe() {
    const s = useVideoPlaybackSession({ descriptor: "{\"take\":1}" })
    probeTransport = s.transport
    // The time a node shows follows the session's clock (#1056).
    const st = useSyncExternalStore(s.clock.subscribe, () => s.clock.current)
    return (
        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
            <Text testID="take-status-time">{st ? st.time.toFixed(6) : "none"}</Text>
        </View>
    )
}

/** One take: play, then FRAMES frames the way the recorder runs them
 *  (video-recorder.test.tsx, step 6), spending `realMs` per frame. Returns
 *  what the node showed on each frame. */
async function take(realMs: number[]): Promise<{ shown: string[]; played: string }> {
    const fake = fakeClockVideo()
    let clockMs = 0
    const hasTimerClock = typeof magerie.setTimerClockMs === "function"
    magerie.video.setPlaybackClockMs(clockMs)
    if (hasTimerClock) magerie.setTimerClockMs(clockMs)
    try {
        mountWithProviders(<Probe />)
        flushAll()
        probeTransport!.play()
        flushAll()
        const shown: string[] = []
        for (let f = 1; f <= FRAMES; f++) {
            // Push the clocks, advance the timers by a frame, spend some
            // real time, render and settle, capture.
            clockMs += 1000 / FPS
            magerie.video.setPlaybackClockMs(clockMs)
            flushAll()
            if (hasTimerClock) magerie.setTimerClockMs(clockMs)
            else magerie.advanceTime(1000 / FPS)
            flushAll()
            await wallSleep(realMs[f % realMs.length])
            magerie.forceRender()
            flushAll()
            magerie.forceRender()
            flushAll()
            shown.push(getText("take-status-time"))
        }
        return { shown, played: fake.time().toFixed(3) }
    } finally {
        probeTransport?.pause()
        // Unmount while the scripted engine is still in, so the session it
        // made is destroyed there rather than on the real engine.
        mountTestHarness(<View />)
        probeTransport = null
        if (hasTimerClock) magerie.setTimerClockMs(null)
        magerie.video.setPlaybackClockMs(null)
        fake.restore()
    }
}

describe("Video playback session in a take: the readout steps on the take's clock (#708)", () => {
    test(`two takes of ${FRAMES} frames at ${FPS} fps, fast and slow real time per frame: the node shows the same time on every frame`, async () => {
        const fast = await take(FAST)
        const slow = await take(SLOW)
        // Liveness: both played the take's time, and the poll stepped the
        // readout several times in each (45 frames at 5 Hz of take time is 3
        // or 4 polls; a take where it never stepped would agree for free).
        const values = (shown: string[]) => {
            const n = new Set(shown.filter(v => v !== "none")).size
            return n >= 3 ? "3+" : String(n)
        }
        const want = (FRAMES / FPS).toFixed(3)
        expect(`played: fast ${fast.played}, slow ${slow.played}`).toBe(`played: fast ${want}, slow ${want}`)
        expect(`readout values: fast ${values(fast.shown)}, slow ${values(slow.shown)}`).toBe("readout values: fast 3+, slow 3+")
        const off: string[] = []
        for (let f = 0; f < FRAMES; f++) {
            if (fast.shown[f] !== slow.shown[f] && off.length < 8) off.push(`frame ${f + 1}: fast ${fast.shown[f]}, slow ${slow.shown[f]}`)
        }
        expect(`frames that differ: ${off.length ? off.join("; ") : "none"}`).toBe("frames that differ: none")
    })
})
