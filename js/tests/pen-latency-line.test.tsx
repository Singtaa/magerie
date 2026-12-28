// The pen-to-screen line (MAGERIE_PEN_LATENCY, src/core/runtime/PenLatencyStats.h;
// how to read it: src/platform/apple/shared/README.md "Pen-to-screen delay").
// The instrument is off in a suite run and a --test window is never on screen,
// so the line is pinned on frames given to it: its fields, the split
// (wait + build + gpu + show) adding up to the delay, the dropped and the
// moveless frames, and the missed-refresh and hitch counts.

import { describe, test, expect } from "./framework"

// [hasMove, arrival, oldest, os, build, commit, gpuEnd, shown], seconds.
type Row = [number, number, number, number, number, number, number, number]

function line(rows: Row[], refreshSec?: number): string {
    return magerie._penLatencyLineForTests(rows, refreshSec)
}

function field(text: string, name: string): number {
    const m = new RegExp(`\\b${name}=([0-9.]+)`).exec(text)
    if (!m) throw new Error(`no ${name}= in: ${text}`)
    return Number(m[1])
}

// "<part> med=<a>": the median after a part's name.
function med(text: string, part: string): number {
    const m = new RegExp(`\\b${part} med=([0-9.]+)`).exec(text)
    if (!m) throw new Error(`no ${part} med= in: ${text}`)
    return Number(m[1])
}

describe("pen-to-screen delay line", () => {
    test("names every field, in order", () => {
        const text = line([[1, 10, 9.99, 0, 10.002, 10.004, 10.009, 10.03]])
        const names = ["frames", "shown", "samples", "dropped", "pending", "fps", "missed", "hitches",
            "delay med", "oldest med", "wait med", "build med", "gpu med", "show med", "os n"]
        let at = 0
        for (const name of names) {
            const i = text.indexOf(` ${name}=`, at)
            expect(i).toBeGreaterThan(at - 1)
            at = i
        }
        expect(text.startsWith("[pen-lat] test ")).toBe(true)
    })

    test("the split adds up to the delay", () => {
        // A move at 10.000 s: the pass 2 ms later, commit 3 ms after that,
        // GPU end 5 ms later, on screen 20 ms after the GPU.
        const text = line([[1, 10, 9.996, 0, 10.002, 10.005, 10.010, 10.030]])
        expect(med(text, "delay")).toBe(30)
        expect(med(text, "oldest")).toBe(34)
        expect(med(text, "wait")).toBe(2)
        expect(med(text, "build")).toBe(3)
        expect(med(text, "gpu")).toBe(5)
        expect(med(text, "show")).toBe(20)
        expect(med(text, "wait") + med(text, "build") + med(text, "gpu") + med(text, "show")).toBe(med(text, "delay"))
    })

    test("a frame that never showed is dropped, and one with no move is not a sample", () => {
        const text = line([
            [1, 10, 10, 0, 10.001, 10.002, 10.004, 10.020],
            [1, 10.008, 10.008, 0, 10.009, 10.010, 10.012, 0],
            [0, 0, 0, 0, 10.017, 10.018, 10.020, 10.028],
        ])
        expect(field(text, "frames")).toBe(3)
        expect(field(text, "shown")).toBe(2)
        expect(field(text, "samples")).toBe(2)
        expect(field(text, "dropped")).toBe(1)
        expect(med(text, "delay")).toBe(20)
    })

    test("a gap of two refreshes is a missed refresh; over two and a half, a hitch", () => {
        const r = 1 / 120
        const at = [0, 1, 2, 4, 5, 8, 9].map(k => 20 + k * r)
        const rows = at.map(s => [1, s - 0.02, s - 0.02, 0, s - 0.015, s - 0.012, s - 0.01, s] as Row)
        const text = line(rows, r)
        expect(field(text, "missed")).toBe(2)
        expect(field(text, "hitches")).toBe(1)
        expect(Math.round(field(text, "fps"))).toBe(Math.round(6 / (9 * r)))
    })

    test("the OS's share counts only an event with an OS time", () => {
        expect(field(line([[1, 10, 10, 0, 10.001, 10.002, 10.003, 10.02]]), "os n")).toBe(0)
        const text = line([[1, 10, 10, 9.997, 10.001, 10.002, 10.003, 10.02]])
        expect(field(text, "os n")).toBe(1)
        expect(med(text, "os n=1")).toBe(3)
    })
})
