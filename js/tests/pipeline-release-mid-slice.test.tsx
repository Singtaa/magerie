// A pipeline released while its eval-lane slice is out (#826).
//
// The scheduler's tick hands a slice to the eval lane, and the next frame
// delivers its completion on the main thread. A board that unmounts in
// between releases the pipeline in that gap. The completion used to run
// anyway: it locked the destroyed pipeline's state mutex, threw
// "recursive_mutex lock failed: Invalid argument" out of a frame, and a test
// run hung (Mac, 2026-10-13, ui-blend-mode's forceRender delivered it).
// Releasing must take the slice back: no completion runs for a pipeline that
// is gone.

import { describe, test, expect } from "./framework"
import type { NativeNodePortOutput } from "../src/magerie"

describe("pipeline release with an eval-lane slice out (#826)", () => {
    test("the slice's completion never runs against the released pipeline", () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0 })!
        let released = false
        try {
            p.setNativeExecutorsEnabled(false)
            g.addNode({ id: "A", type: "noise", x: 0, y: 0, params: { seed: 1 } })
            p.setExecutorCallback((): { outputs: NativeNodePortOutput[] } => ({ outputs: [] }))
            p.bindGraph(g.id)
            p.markNodeDirty("A")
            p.requestExecution()

            // The worker has run the slice; its completion waits for a frame.
            expect(p._submitSliceForTests()).toBe(true)

            p.release()
            released = true

            const drained = magerie.pipeline._drainEvalLaneForTests()
            expect(drained.error).toBe("")
            expect(drained.ran).toBe(false)
        } finally {
            if (!released) p.release()
            g.release()
        }
    })

    // #1115: the eval thread calls the executor with the pipeline's state
    // unlocked. NativePipelineEngine.dispose() clears the executor and then
    // releases, both on main, and either could land inside that call: the
    // cleared std::function threw bad_function_call (SIGABRT), and ~Pipeline
    // nulled its impl before waiting for the slice, so the executor's
    // p->IsOnMainThread() read a null impl (SIGSEGV). The hook holds the
    // worker just before the call, as a preempted thread does.
    function heldPipeline() {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0 })!
        p.setNativeExecutorsEnabled(false)
        g.addNode({ id: "A", type: "noise", x: 0, y: 0, params: { seed: 1 } })
        p.setExecutorCallback((): { outputs: NativeNodePortOutput[] } => ({ outputs: [] }))
        p.bindGraph(g.id)
        p.markNodeDirty("A")
        p.requestExecution()
        return { g, p }
    }

    test("dispose's order, executor cleared then release, with the executor call due (#1115)", () => {
        const { g, p } = heldPipeline()
        let released = false
        try {
            // Liveness: the worker sits unlocked, its executor call due.
            expect(p._holdSliceAtExecutorForTests(150)).toBe(true)
            p.setExecutorCallback(null)
            p.release()
            released = true
            const drained = magerie.pipeline!._drainEvalLaneForTests()
            expect(drained.error).toBe("")
            expect(drained.ran).toBe(false)
        } finally {
            if (!released) p.release()
            g.release()
        }
    })

    // #303 red on the box (5 Nov, full on 09d11d87c): a leading-edge epoch
    // took 3 ticks, not 1, while the PC was in use. tickForTests waited for
    // the slice by a yield COUNT, which load runs out in a few ms. One tick
    // must deliver its slice however long the worker takes over it.
    test("one tick delivers a slice the worker is slow over (#303)", () => {
        const { g, p } = heldPipeline()
        let batches = 0
        try {
            p.setBatchCallback(() => { batches++ })
            // Liveness: the worker sits in a 400 ms hold, the slice still out.
            expect(p._holdSliceAtExecutorForTests(400)).toBe(true)
            expect(batches).toBe(0)
            p.tickForTests()
            expect(batches).toBe(1)
        } finally {
            p.setBatchCallback(null)
            p.release()
            g.release()
        }
    })

    test("release alone with the executor call due (#1115)", () => {
        const { g, p } = heldPipeline()
        let released = false
        try {
            expect(p._holdSliceAtExecutorForTests(150)).toBe(true)
            p.release()
            released = true
            const drained = magerie.pipeline!._drainEvalLaneForTests()
            expect(drained.error).toBe("")
            expect(drained.ran).toBe(false)
        } finally {
            if (!released) p.release()
            g.release()
        }
    })
})
