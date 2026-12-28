// Timeline waveform: source-window slicing/downsampling + the fetch/cache
// (#415 A3). The pill render is verified in video-timeline-ui.test.tsx.

import { describe, test, expect, beforeEach, afterEach, stubNative, installMockTimers, uninstallMockTimers } from "./framework"
import { subscribeAudioPeaks, getCachedPeaks, waveformBarHeights } from "../src/node-graph/videoWaveform"
import type { MockTimerHandle } from "./framework"
import { _resetAudioPeaksCacheForTests } from "../src/video/testing"

describe("videoWaveform - waveformBarHeights (#415 A3)", () => {
    // A 0..1 ramp: later source positions have higher peaks, so a window's bar
    // values reveal WHICH part of the source it covers.
    const ramp = Array.from({ length: 100 }, (_, i) => i / 99)

    test("full window covers the whole source, downsampled to barCount", () => {
        const bars = waveformBarHeights(ramp, 0, 1, 10)
        expect(bars.length).toBe(10)
        expect(bars[0]).toBeLessThan(bars[9])   // ramp rises left -> right
        expect(bars.every(b => b >= 0 && b <= 1)).toBe(true)
    })

    test("trim/speed shift the window: a later window has higher bars (source-window mapping)", () => {
        const firstHalf = waveformBarHeights(ramp, 0, 0.5, 10)
        const secondHalf = waveformBarHeights(ramp, 0.5, 1, 10)
        expect(firstHalf.length).toBe(10)
        expect(secondHalf.length).toBe(10)
        // The second-half window starts further up the ramp than the first-half.
        expect(secondHalf[0]).toBeGreaterThan(firstHalf[0])
        // ...and the first-half window's max is below the full source max.
        expect(firstHalf[9]).toBeLessThan(waveformBarHeights(ramp, 0, 1, 10)[9])
    })

    test("empty peaks / zero bars / clamped fractions", () => {
        expect(waveformBarHeights([], 0, 1, 10)).toEqual([])
        expect(waveformBarHeights([0.5, 0.5], 0, 1, 0)).toEqual([])
        expect(waveformBarHeights([0.2, 0.4, 0.6, 0.8], -1, 2, 4).length).toBe(4)  // clamp to [0,1]
    })
})

describe("videoWaveform - extreme zoom scrolls smoothly (#649)", () => {
    // The issue's numbers: 512 peak bins for the file, a 3 minute clip about
    // 72,000 px wide at MAX_PX_PER_SEC, a 600 px window = 300 bars of 2 px.
    // Each bin gets its own value, so a bar names the bin it sampled.
    const BINS = 512
    const CLIP_PX = 72000
    const peaks = Array.from({ length: BINS }, (_, i) => ((i * 37) % BINS) / BINS)
    const barsAt = (leftPx: number, widthPx: number) =>
        waveformBarHeights(peaks, leftPx / CLIP_PX, (leftPx + widthPx) / CLIP_PX, Math.floor(widthPx / 2))
    const mismatches = (a: number[], b: number[]) => a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0)

    test("scrolling one bar slides the waveform one bar (no freeze, then a jump)", () => {
        // Outward bin snapping drew the same 300 bars for 87 of the first 300
        // px of scroll, then jumped a whole bin.
        let worst = 0
        for (let x = 30000; x < 30300; x += 2) {
            const here = barsAt(x, 600)
            const next = barsAt(x + 2, 600)
            worst = Math.max(worst, mismatches(next.slice(0, -1), here.slice(1)))
        }
        expect(worst).toBeLessThan(2)
    })

    test("a span drawn whole matches the same span drawn as two halves", () => {
        // Snapping each half outward stretched it: [60,60,60,60,60] bar runs
        // whole against [50,50,100,50,50] in halves.
        const whole = barsAt(30000, 600)
        const halves = [...barsAt(30000, 300), ...barsAt(30300, 300)]
        expect(halves.length).toBe(whole.length)
        expect(mismatches(whole, halves)).toBeLessThan(2)
    })

    test("each bar is the bin under it: a window inside one bin draws only that bin", () => {
        // 72,000 / 512 = ~140.6 px per bin; px 300..400 sit inside bin 2.
        const bars = barsAt(300, 100)
        expect(bars.length).toBe(50)
        expect(bars.every(b => b === peaks[2])).toBe(true)
    })
})

describe("videoWaveform - fetch/cache (#415 A3)", () => {
    test("fetches once per path, resolves, notifies all subscribers", () => {
        _resetAudioPeaksCacheForTests()
        const calls: string[] = []
        let resolveCb: ((p: number[] | null) => void) | null = null
        stubNative(magerie.video, "audioPeaks", ((path: string, _bins: number, cb: (p: number[] | null) => void) => {
            calls.push(path); resolveCb = cb
        }) as typeof magerie.video.audioPeaks)
        try {
            let notified = 0
            const un1 = subscribeAudioPeaks("/a.m4a", () => { notified++ })
            const un2 = subscribeAudioPeaks("/a.m4a", () => { notified++ })   // same path
            expect(calls).toEqual(["/a.m4a"])            // ONE native fetch (deduped)
            expect(getCachedPeaks("/a.m4a")).toBe(null)  // pending
            resolveCb!([0.1, 0.9])
            expect(getCachedPeaks("/a.m4a")).toEqual([0.1, 0.9])
            expect(notified).toBe(2)                     // both subscribers fired
            un1(); un2()
        } finally {
            _resetAudioPeaksCacheForTests()
        }
    })

    test("re-subscribing across many render cycles never re-fetches (drag flood guard #419 V1d)", () => {
        // A clip drag re-renders the timeline many times; each mount re-subscribes
        // the source path. The module cache must serve every one so the native
        // audioPeaks decode is kicked at most ONCE - a regression here would flood
        // the shared decode queue and reproduce the post-drop drag lag.
        _resetAudioPeaksCacheForTests()
        const calls: string[] = []
        let resolveCb: ((p: number[] | null) => void) | null = null
        stubNative(magerie.video, "audioPeaks", ((path: string, _bins: number, cb: (p: number[] | null) => void) => {
            calls.push(path); resolveCb = cb
        }) as typeof magerie.video.audioPeaks)
        try {
            const u0 = subscribeAudioPeaks("/v.mp4", () => {})
            resolveCb!([0.5])   // resolve the one fetch
            u0()
            for (let i = 0; i < 50; i++) {   // 50 re-render subscribe/unsubscribe cycles
                const u = subscribeAudioPeaks("/v.mp4", () => {})
                u()
            }
            expect(calls).toEqual(["/v.mp4"])   // still exactly ONE native fetch
        } finally {
            _resetAudioPeaksCacheForTests()
        }
    })

    // A failure kept as [] blanked the source's waveform for the session (#901).
    describe("a failed decode is asked again, never kept as no audio (#901)", () => {
        let asks: Array<(p: number[] | null) => void>
        let timers: MockTimerHandle
        let lands: number
        let unsubscribe: () => void
        const look = () => getCachedPeaks("/f.m4a")
        beforeEach(() => {
            _resetAudioPeaksCacheForTests()
            timers = installMockTimers()
            asks = []
            lands = 0
            stubNative(magerie.video, "audioPeaks", ((_p: string, _b: number, cb: (p: number[] | null) => void) => {
                asks.push(cb)
            }) as typeof magerie.video.audioPeaks)
            unsubscribe = subscribeAudioPeaks("/f.m4a", () => { lands++ })
        })
        afterEach(() => {
            unsubscribe()
            // Before the real timers come back: the retry timers are mock ids.
            _resetAudioPeaksCacheForTests()
            uninstallMockTimers()
        })

        test("a failure reads not-yet; its wait's end asks again and lands the peaks", () => {
            expect(asks.length).toBe(1)
            asks[0](null)
            expect(look()).toBe(null)
            // Liveness: the failure landed and armed its wait.
            expect(timers.list().map(t => t.delay)).toEqual([250])
            timers.fireNext()
            expect(asks.length, "the wait's end asked again").toBe(2)
            asks[1]([0.5, 0.25])
            expect(look()).toEqual([0.5, 0.25])
            expect(lands, "one landing: the answer").toBe(1)
        })

        test("no audio track is an answer, and stays one", () => {
            asks[0]([])
            expect(look()).toEqual([])
            expect(lands).toBe(1)
            expect(asks.length).toBe(1)
            expect(timers.pending).toBe(0)
        })
    })
})
