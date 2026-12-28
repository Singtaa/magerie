// Frames only for drawing (src/core/runtime/MainLoop.h). With the platform frame
// driver held paused, work that ARRIVES from another thread must still run,
// through mainloop::Wake() and App::NextDeadline() alone: a JS timer, an
// async image decode (TaskQueue), terminal output (the PTY reader thread).
//
// No case polls. A short polling timer is itself a deadline, and App::Service
// drains every queue on it, so a producer that forgot to wake would still
// pass. Each case waits on the work's own completion, guarded only by a long
// timer, and asserts:
//   - it landed promptly (a missing wake parks it until the guard fires);
//   - the stall detector saw nothing (a queue left non-empty over 200 ms
//     while paused is a producer that enqueued without waking);
//   - no App::Update ran (the liveness gate: the work ran without a frame).
// The MCP request path, which needs a port, is frame-driver-paused-http.

import { describeIf, test, expect, skip, wallSleep, missing } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameDriverPausedForTests === "function"

const GUARD_MS = 5000
const PROMPT_MS = 500

/** A pause (or vsync suppression) governs the NEXT run-loop pass. Test code
 *  that sets it from inside an App::Update is followed by the rest of that
 *  Update, pipeline ticks included (a native trace caught exactly that). One
 *  timer turn is not enough: a test that starts in the rAF phase (the previous
 *  case ended in a rAF callback) gets its timer fired by the same Update,
 *  since TickTimers advances the JS clock by the frame delta first. So wait
 *  until a later pass has been counted, whatever phase this started in. */
const loopPasses = () => {
    const c = magerie._frameLoopCountsForTests()
    return c.updates + c.services
}
async function nextPass(): Promise<void> {
    const p0 = loopPasses()
    for (let i = 0; i < 50 && loopPasses() === p0; i++) {
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 0))
    }
}

interface Paused<T> { value: T | null, ms: number, updates: number, services: number, stalls: number }

/** Run `start` with the frame driver held paused and wait for the value it
 *  delivers through `done`, or GUARD_MS. Measures from the call to delivery. */
async function whilePaused<T>(start: (done: (v: T) => void) => void): Promise<Paused<T>> {
    const stalls0 = magerie._frameStallsForTests().count
    magerie._frameDriverPausedForTests(true)
    try {
        await nextPass()
        const counts0 = magerie._frameLoopCountsForTests()
        const t0 = Date.now()
        const value = await new Promise<T | null>((resolve) => {
            const guard = setTimeout(() => resolve(null), GUARD_MS)
            start((v) => { clearTimeout(guard); resolve(v) })
        })
        const ms = Date.now() - t0
        const counts1 = magerie._frameLoopCountsForTests()
        return {
            value, ms,
            updates: counts1.updates - counts0.updates,
            services: counts1.services - counts0.services,
            stalls: magerie._frameStallsForTests().count - stalls0,
        }
    } finally {
        magerie._frameDriverPausedForTests(false)
    }
}

describeIf(hooksPresent, "frame driver: paced work runs on the timer clock with no vsync (display asleep)", () => {
    // The display link delivers no vsync while the display sleeps or the
    // window is hidden. Paced work (rAF, pipeline slices, canvas drains) must
    // still tick, on the timer clock (Update; a dirty frame is drawn at 10 Hz
    // at most, frame-driver-asleep.test.tsx); see PacedClock in
    // MetalView.mm. Each case has a liveness twin under the full test pause,
    // where the same work must NOT run, so the timer-clock half cannot pass
    // for free.
    const SUPPRESSED_MS = 3000
    const PAUSED_MS = 300
    const numberNode = (value: number) => ({
        id: "fdp-nb", type: "number", x: 0, y: 0, label: "number",
        inputs: [{ id: "in-value", name: "Value", type: "number" }],
        outputs: [{ id: "out-value", name: "Value", type: "number" }],
        params: { mode: "scalar", value, x: 0, y: 0, z: 0, w: 0 },
    }) as unknown as ExecutableNode

    // `live()` turns false once the case has settled (done or timed out): a
    // poll that reschedules itself must stop then, or its 20 ms timer wakes
    // the loop for every test after this one (it failed frame-driver-caret
    // in a full run, 2026-10-10).
    async function withClock<T>(mode: "noVsync" | "paused", start: (done: (v: T) => void, live: () => boolean) => void, ms: number):
        Promise<{ value: T | null, updates: number, renders: number, elapsedMs: number }> {
        if (mode === "noVsync") magerie._frameVsyncSuppressedForTests(true)
        else magerie._frameDriverPausedForTests(true)
        try {
            await nextPass()
            const counts0 = magerie._frameLoopCountsForTests()
            const t0 = Date.now()
            let settled = false
            const value = await new Promise<T | null>((resolve) => {
                const guard = setTimeout(() => { settled = true; resolve(null) }, ms)
                start((v) => { clearTimeout(guard); settled = true; resolve(v) }, () => !settled)
            })
            const counts1 = magerie._frameLoopCountsForTests()
            return { value, updates: counts1.updates - counts0.updates, renders: counts1.renders - counts0.renders, elapsedMs: Date.now() - t0 }
        } finally {
            if (mode === "noVsync") magerie._frameVsyncSuppressedForTests(false)
            else magerie._frameDriverPausedForTests(false)
        }
    }

    test("a rAF callback runs on the timer clock; not under the full pause", async () => {
        if (typeof magerie._frameVsyncSuppressedForTests !== "function") return skip(missing("vsync-hook"))
        const paused = await withClock<boolean>("paused", (done) => { requestAnimationFrame(() => done(true)) }, PAUSED_MS)
        expect(paused.value).toBe(null)
        expect(paused.updates).toBe(0)
        // Released, the callback queued above runs on the next frame; wait it out.
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 100))
        const r = await withClock<boolean>("noVsync", (done) => { requestAnimationFrame(() => done(true)) }, SUPPRESSED_MS)
        expect(r.value).toBe(true)
        expect(r.updates).toBeGreaterThan(0)
        // The timer clock ticks Update and draws a dirty frame at 10 Hz at
        // most (e774e65c; the callback's own Update marks the frame dirty). On
        // Windows a loop that ignored the suppression would still frame on
        // vblank, far above that bound.
        expect(r.renders).toBeLessThanOrEqual(Math.ceil(r.elapsedMs / 100) + 1)
    })

    test("a paced pipeline run completes on the timer clock; not under the full pause", async () => {
        if (typeof magerie._frameVsyncSuppressedForTests !== "function") return skip(missing("vsync-hook"))
        // nodeComplete is not the observable: a Number node's completes inside
        // setGraph, paused or not. A run is an epoch Pipeline::Tick starts,
        // and Tick runs only in App::Update.
        const run = async (mode: "noVsync" | "paused", value: number, ms: number) => {
            const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 0 })
            const handle = (engine as unknown as { handle: { getSchedulerStats(): { epochsStarted: number } } }).handle
            try {
                return await withClock<number>(mode, (done, live) => {
                    // autoExecute: setGraph requests a run that Pipeline::Tick
                    // then paces, the path an agent's graph edit takes.
                    engine.setGraph([numberNode(value)], [])
                    const poll = () => {
                        if (!live()) return
                        const epochs = handle.getSchedulerStats().epochsStarted
                        if (epochs > 0 && engine.getState().status !== "executing") done(epochs)
                        else setTimeout(poll, 20)
                    }
                    poll()
                }, ms)
            } finally {
                engine.dispose()
            }
        }
        const paused = await run("paused", 7, PAUSED_MS)
        expect(paused.value).toBe(null)
        expect(paused.updates).toBe(0)
        const r = await run("noVsync", 11, SUPPRESSED_MS)
        expect(r.value).toBeGreaterThan(0)
        expect(r.updates).toBeGreaterThan(0)
        expect(r.renders).toBeLessThanOrEqual(Math.ceil(r.elapsedMs / 100) + 1)   // 10 Hz at most, as above
    })

    test("a timelapse capture lands with no vsync", async () => {
        if (typeof magerie._frameVsyncSuppressedForTests !== "function") return skip(missing("vsync-hook"))
        if (!magerie.canvas || !magerie.gpu) return skip(missing("canvas", "gpu"))
        // A capture is paced work: App::WantsFrame covers it while it is on
        // its way, and the per-frame drain polls its readback. But an encode
        // completion (task queue, run by Service) also Pumps the queue, so a
        // capture often lands with no frame at all. So this pins that it LANDS
        // with no vsync; it cannot prove the timer clock carries it, and the
        // red check (no timer clock) does not fail it. The rAF and pipeline
        // cases above are the timer clock's proof.
        const stats = () => magerie.canvas!.timelapseCaptureStats()
        const handle = magerie.canvas.create(128, 128)!
        try {
            const layer = handle.addLayer()
            handle.startTimelapseRecording()
            handle.beginStroke(layer, { size: 14, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
                color: { r: 0.9, g: 0.4, b: 0.6, a: 1 } })
            handle.dab(20, 30, 8, 1, 0)
            handle.dab(35, 40, 8, 1, 0)
            const r = await withClock<boolean>("noVsync", (done, live) => {
                handle.commitStroke()
                // Liveness: the commit put a capture on its way.
                expect(stats().pendingWork).toBe(true)
                const poll = () => { if (!live()) return; if (!stats().pendingWork) done(true); else setTimeout(poll, 20) }
                poll()
            }, SUPPRESSED_MS)
            expect(r.value).toBe(true)
        } finally {
            handle.release()
        }
    })

})

describeIf(hooksPresent, "frame driver paused: arriving work runs without frames", () => {
    test("a JS timer fires at its deadline", async () => {
        const r = await whilePaused<number>((done) => {
            const t = Date.now()
            setTimeout(() => done(Date.now() - t), 40)
        })
        expect(r.value).not.toBe(null)
        expect(r.value!).toBeGreaterThanOrEqual(35)
        expect(r.value!).toBeLessThan(PROMPT_MS)
        expect(r.services).toBeGreaterThan(0)
        expect(r.updates).toBe(0)
        expect(r.stalls).toBe(0)
    })

    test("an async image decode lands through the task queue", async () => {
        const gpu = createGPUContext()
        // The raw binding: the GPUContext wrapper returns a Promise, and this
        // test pins the native completion's own delivery.
        const decodeAsync = magerie.gpu?.loadImageFromBytesAsync
        if (!gpu || !isGPUAvailable() || !decodeAsync || !gpu.encodeTextureToPng) {
            return skip(missing("gpu"))
        }
        const w = 64, h = 32
        const rgba = new Uint8Array(w * h * 4).fill(200)
        const src = gpu.createTextureFromRGBA(rgba, w, h)
        const png = gpu.encodeTextureToPng(src)!
        gpu.releaseTexture(src)
        const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer

        type Decoded = { textureId: string, width: number, height: number } | null
        const r = await whilePaused<{ result: Decoded }>((done) => {
            // "" skips the decode cache, so the callback cannot run inline.
            decodeAsync(bytes, "", (result) => done({ result }))
        })
        expect(r.value).not.toBe(null)
        const decoded = r.value!.result
        expect(decoded).not.toBe(null)
        if (decoded) {
            expect(decoded.width).toBe(w)
            expect(decoded.height).toBe(h)
            gpu.releaseTexture(decoded.textureId)
        }
        expect(r.ms).toBeLessThan(PROMPT_MS)
        expect(r.updates).toBe(0)
        expect(r.stalls).toBe(0)
    })

    test("terminal output is parsed as it arrives", async () => {
        if (!magerie.terminal || !magerie.terminal.isAvailable()) return skip(missing("terminal"))
        let id = ""
        try {
            // The shell's first output arrives on the PTY reader thread. One
            // long wait, no polling: the bytes must be parsed by the time it
            // ends, and must not sit queued while paused (the stall check).
            const r = await whilePaused<string>((done) => {
                id = magerie.terminal.createSession(80, 24)
                void wallSleep(1500).then(() => done(magerie.terminal.debugGetScreenText(id) ?? ""))
            })
            expect(id).not.toBe("")
            expect((r.value ?? "").trim().length).toBeGreaterThan(0)
            expect(r.updates).toBe(0)
            expect(r.stalls).toBe(0)
        } finally {
            if (id) magerie.terminal.killSession(id)
        }
    })
})
