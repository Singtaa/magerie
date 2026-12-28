// serveLiveFrame unit coverage (#455, #1060): region steps in order,
// pass-through, intermediate release after complete, throw-degrade. Plus
// serveTransitionFrame (#456): interface binding, transition-local clock,
// degrade on missing graph/interface. The transport + schema + ClipClock
// are pinned by the pixel e2e (video-live-frame-service.test).

import { describe, test, expect } from "./framework"
import { serveLiveFrame, serveTransitionFrame } from "../src/app"
import type { LiveFrameRunner } from "../src/app"
import { encodeRegionRef } from "../src/video"

/** One node's region: the frame in at its image input, out of its output. */
const step = (nodeId: string) => encodeRegionRef({ g: "root", in: [[nodeId, "in-image"]], out: [nodeId, "out-image"] })

function harness(runImpl: (exitNodeId: string, input: string) => string | undefined) {
    const calls: Array<[string, string]> = []
    const regionCalls: unknown[][] = []
    const released: string[] = []
    let completed: [number, string] | null = null
    const runner: LiveFrameRunner = {
        runTransitionGraph: () => undefined,   // unused by the filter suite
        runRegion: (...args) => {
            const [, bindings, exitNodeId, , w, h] = args
            expect(w).toBe(64)
            expect(h).toBe(48)
            regionCalls.push(args)
            const input = bindings[0].textureId ?? ""
            calls.push([exitNodeId, input])
            return runImpl(exitNodeId, input)
        },
    }
    return {
        calls, released, regionCalls,
        completedRef: () => completed,
        serve: (ref: string) => serveLiveFrame({
            runner: () => runner,
            releaseTexture: (id) => released.push(id),
            complete: (id, out) => { completed = [id, out] },
        }, 7, ref, "src", 1.25, 64, 48),
    }
}

describe("serveLiveFrame (#455, #1060)", () => {
    test("runs the steps in order, threading outputs; releases intermediates AFTER complete", () => {
        const h = harness((exit, input) => `${input}|${exit}`)
        h.serve(`${step("f1")}\n${step("f2")}`)
        expect(h.calls).toEqual([["f1", "src"], ["f2", "src|f1"]])
        expect(h.completedRef()).toEqual([7, "src|f1|f2"])
        expect(h.released).toEqual(["src|f1", "src|f1|f2"])
    })

    test("a ref that is not a region (an old clip filter's node id) passes through; so does an empty result", () => {
        const h = harness((exit) => (exit === "weak" ? undefined : "out"))
        h.serve(`f-old\n${step("weak")}\n${step("f3")}`)
        expect(h.calls).toEqual([["weak", "src"], ["f3", "src"]])
        expect(h.completedRef()).toEqual([7, "out"])
    })

    test("all pass-through completes with the SOURCE id (engine treats as unfiltered)", () => {
        const h = harness(() => undefined)
        h.serve(step("weak"))
        // Liveness: the step ran.
        expect(h.calls.length).toBe(1)
        expect(h.completedRef()).toEqual([7, "src"])
        expect(h.released).toEqual([])
    })

    test("a throwing step degrades the frame ('' complete) and still releases owned textures", () => {
        let n = 0
        const h = harness(() => { if (++n === 2) throw new Error("boom"); return `t${n}` })
        h.serve(`${step("f1")}\n${step("f2")}`)
        expect(h.completedRef()).toEqual([7, ""])
        expect(h.released).toEqual(["t1"])
    })

    test("a filtered video's region step runs on the frame at every bound port, on clip time (#1060)", () => {
        const h = harness(() => "region-out-1")
        h.serve(encodeRegionRef({ g: "g1", in: [["levels", "in-image"], ["blend", "in-b"]], out: ["blend", "out-image"] }))
        expect(h.regionCalls).toEqual([["g1", [
            { nodeId: "levels", portId: "in-image", textureId: "src", width: 64, height: 48 },
            { nodeId: "blend", portId: "in-b", textureId: "src", width: 64, height: 48 },
        ], "blend", "out-image", 64, 48, 1.25]])
        expect(h.completedRef()).toEqual([7, "region-out-1"])
        expect(h.released).toEqual(["region-out-1"])
    })
})

// serveTransitionFrame (#456)

function transitionHarness(opts?: {
    runImpl?: (args: unknown[]) => string | undefined
    iface?: { outNodeId: string; inNodeId: string; progressNodeId: string } | null
    mirrored?: boolean
}) {
    const calls: unknown[][] = []
    const released: string[] = []
    let completed: [number, string] | null = null
    const runner: LiveFrameRunner = {
        runRegion: () => undefined,
        runTransitionGraph: (...args) => {
            calls.push(args)
            return opts?.runImpl ? opts.runImpl(args) : "blended"
        },
    }
    return {
        calls, released,
        completedRef: () => completed,
        serve: () => serveTransitionFrame({
            runner: () => runner,
            resolveChildGraphId: () => (opts?.mirrored === false ? null : "cg-t"),
            resolveTransitionInterface: () => (opts?.iface === undefined
                ? { outNodeId: "iA", inNodeId: "iB", progressNodeId: "p" }
                : opts.iface),
            releaseTexture: (id) => released.push(id),
            complete: (id, out) => { completed = [id, out] },
        }, 9, "sg-wipe", "texA", "texB", 0.5, 0.8, 64, 48),
    }
}

describe("serveTransitionFrame (#456)", () => {
    test("binds interface ids + transition-local clock (progress * duration); releases after complete", () => {
        const h = transitionHarness()
        h.serve()
        expect(h.calls.length).toBe(1)
        // (cgid, srcA, srcB, outNode, inNode, progressNode, progress, w, h, timeOverride)
        expect(h.calls[0]).toEqual(["cg-t", "texA", "texB", "iA", "iB", "p", 0.5, 64, 48, 0.4])
        expect(h.completedRef()).toEqual([9, "blended"])
        expect(h.released).toEqual(["blended"])
    })

    test("unmirrored graph or non-transition interface degrades ('' complete, sources untouched)", () => {
        const h1 = transitionHarness({ mirrored: false })
        h1.serve()
        expect(h1.completedRef()).toEqual([9, ""])
        expect(h1.calls.length).toBe(0)
        expect(h1.released).toEqual([])

        const h2 = transitionHarness({ iface: null })
        h2.serve()
        expect(h2.completedRef()).toEqual([9, ""])
        expect(h2.calls.length).toBe(0)
    })

    test("a failed or throwing run degrades ('' complete)", () => {
        const h1 = transitionHarness({ runImpl: () => undefined })
        h1.serve()
        expect(h1.completedRef()).toEqual([9, ""])
        expect(h1.released).toEqual([])

        const h2 = transitionHarness({ runImpl: () => { throw new Error("boom") } })
        h2.serve()
        expect(h2.completedRef()).toEqual([9, ""])
    })
})
