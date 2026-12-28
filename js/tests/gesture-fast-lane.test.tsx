// Pipeline gesture fast-lane (#428).
//
// During an interim gesture the fast-lane drops the pipeline debounce to 0 so the
// preview tracks the pointer (instead of the ~10fps the idle debounce caps it at),
// then restores the configured value on commit. These pin the mechanism: the drop,
// the capture-the-live-value restore (prod runs 50, NOT the 100 the issue quoted),
// and the no-commit cancel watchdog (the gesture controls have no pointer-cancel).

import { describe, test, expect } from "./framework"
import { createGestureFastLane, type FastLaneEngine, type FastLaneTimers } from "../src/app/gestureFastLane"
import { NativePipelineEngine } from "../src/pipeline"

function mockEngine(initial = 50): { engine: FastLaneEngine; calls: number[]; current: () => number; gesture: () => boolean } {
    const calls: number[] = []
    let debounceMs = initial
    let gesture = false
    const engine: FastLaneEngine = {
        getDebounceMs: () => debounceMs,
        setDebounceMs(ms: number) {
            debounceMs = ms
            calls.push(ms)
        },
        setGestureActive(on: boolean) { gesture = on },
    }
    return { engine, calls, current: () => debounceMs, gesture: () => gesture }
}

// Manual timer so the watchdog fires exactly when the test says, never on wall clock.
function manualTimers(): { timers: FastLaneTimers; fire: () => void; armed: () => boolean } {
    let pending: (() => void) | null = null
    return {
        timers: {
            set(fn) { pending = fn; return 1 },
            clear() { pending = null },
        },
        fire() { const p = pending; pending = null; p?.() },
        armed() { return pending !== null },
    }
}

describe("gesture fast-lane (#428)", () => {
    test("drops debounce to 0 on the first interim and restores on commit", () => {
        const { engine, calls, current } = mockEngine(50)
        const fl = createGestureFastLane(engine, 250, manualTimers().timers)
        fl.onParamChange(true)
        expect(current()).toBe(0)
        fl.onParamChange(true)   // more drag frames
        fl.onParamChange(true)
        expect(current()).toBe(0)   // still fast, not re-captured
        fl.onParamChange(false)  // commit
        expect(current()).toBe(50)
        // Exactly one drop + one restore for the whole gesture (not per-frame churn).
        expect(calls).toEqual([0, 50])
    })

    test("restores the LIVE configured value, not a hardcoded 100", () => {
        // Production runs debounceMs 50; a naive "restore 100" would silently change it.
        const { engine, current } = mockEngine(50)
        const fl = createGestureFastLane(engine, 250, manualTimers().timers)
        fl.onParamChange(true)
        fl.onParamChange(false)
        expect(current()).toBe(50)
    })

    test("watchdog restores debounce when a gesture never commits", () => {
        const { engine, current } = mockEngine(50)
        const mt = manualTimers()
        const fl = createGestureFastLane(engine, 250, mt.timers)
        fl.onParamChange(true)
        expect(current()).toBe(0)
        expect(mt.armed()).toBe(true)   // watchdog armed
        mt.fire()                       // pointer stopped with no commit -> watchdog fires
        expect(current()).toBe(50)
        expect(mt.armed()).toBe(false)
    })

    test("re-arms the watchdog each interim so a live drag never restores mid-gesture", () => {
        const { engine, current } = mockEngine(50)
        const mt = manualTimers()
        const fl = createGestureFastLane(engine, 250, mt.timers)
        fl.onParamChange(true)
        fl.onParamChange(true)   // clears + re-arms
        fl.onParamChange(true)
        expect(current()).toBe(0)   // still fast-lane through the drag
        mt.fire()                                  // only fires after the drag stops
        expect(current()).toBe(50)
    })

    test("a second gesture after commit drops again (no stuck state)", () => {
        const { engine, calls, current } = mockEngine(50)
        const fl = createGestureFastLane(engine, 250, manualTimers().timers)
        fl.onParamChange(true); fl.onParamChange(false)
        fl.onParamChange(true); fl.onParamChange(false)
        expect(calls).toEqual([0, 50, 0, 50])
        expect(current()).toBe(50)
    })

    test("dispose restores immediately (unmount safety)", () => {
        const { engine, current } = mockEngine(50)
        const fl = createGestureFastLane(engine, 250, manualTimers().timers)
        fl.onParamChange(true)
        fl.dispose()
        expect(current()).toBe(50)
    })

    test("a non-interim (programmatic) param change is a no-op, not a spurious restore", () => {
        const { engine, calls, current } = mockEngine(50)
        const fl = createGestureFastLane(engine, 250, manualTimers().timers)
        fl.onParamChange(false)   // never in a gesture
        expect(calls).toEqual([])
        expect(current()).toBe(50)
    })

    test("drives a real NativePipelineEngine (debounce 0 during the gesture is what removes the ~10fps idle)", () => {
        // Bridges the mock tests to production: the fast-lane reads/writes the real
        // engine's debounce through getDebounceMs/setDebounceMs. With debounce 0 the
        // native latest-wins scheduler stops idle-gating epochs (cadence -> epoch
        // duration); the epochs-per-debounce relationship itself is pinned in
        // playback-pipeline.test.tsx. autoExecute:false + no graph keeps this timing-free.
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 50 })
        const fl = createGestureFastLane(engine)
        expect(engine.getDebounceMs()).toBe(50)
        fl.onParamChange(true)
        expect(engine.getDebounceMs()).toBe(0)   // fast-lane engaged on the real engine
        fl.onParamChange(true)
        expect(engine.getDebounceMs()).toBe(0)
        fl.onParamChange(false)
        expect(engine.getDebounceMs()).toBe(50)  // restored
        fl.dispose()
    })

    // The pipeline's gesture flag (#1314) spans the gesture exactly, and
    // clears however it ends: a flag stuck on keeps the release hops off.
    test("holds the gesture flag for the gesture and clears it on each end", () => {
        const ends: Array<[string, (fl: ReturnType<typeof createGestureFastLane>, mt: ReturnType<typeof manualTimers>) => void]> = [
            ["commit", fl => fl.onParamChange(false)],
            ["watchdog (no commit)", (_fl, mt) => mt.fire()],
            ["dispose", fl => fl.dispose()],
        ]
        for (const [name, end] of ends) {
            const { engine, gesture } = mockEngine(50)
            const mt = manualTimers()
            const fl = createGestureFastLane(engine, 250, mt.timers)
            expect(gesture()).toBe(false)
            fl.onParamChange(true)
            fl.onParamChange(true)
            expect(gesture()).toBe(true)
            end(fl, mt)
            if (gesture()) throw new Error(`the flag stuck on after ${name}`)
        }
    })

    test("an error restoring the debounce still clears the flag, and the reverse", () => {
        const a = mockEngine(50)
        const fl = createGestureFastLane({ ...a.engine, setDebounceMs(ms) { if (ms !== 0) throw new Error("restore failed"); a.engine.setDebounceMs(ms) } }, 250, manualTimers().timers)
        fl.onParamChange(true)
        expect(a.gesture()).toBe(true)
        expect(() => fl.onParamChange(false)).toThrow()
        expect(a.gesture()).toBe(false)

        const b = mockEngine(50)
        const fl2 = createGestureFastLane({ ...b.engine, setGestureActive(on) { if (!on) throw new Error("flag failed"); b.engine.setGestureActive(on) } }, 250, manualTimers().timers)
        fl2.onParamChange(true)
        expect(b.current()).toBe(0)
        expect(() => fl2.onParamChange(false)).toThrow()
        expect(b.current()).toBe(50)
        // Not left in a gesture: the next one starts fresh.
        fl2.onParamChange(true)
        expect(b.current()).toBe(0)
    })

    test("drives the real engine's gesture flag", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 50 })
        const fl = createGestureFastLane(engine)
        expect(engine.isGestureActive()).toBe(false)
        fl.onParamChange(true)
        expect(engine.isGestureActive()).toBe(true)
        fl.onParamChange(false)
        expect(engine.isGestureActive()).toBe(false)
        fl.dispose()
    })
})
