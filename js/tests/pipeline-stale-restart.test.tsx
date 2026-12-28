// A restart asked for in an epoch that then finishes must not abort the next
// one (#1377).
//
// A request landing mid-epoch sets the restart flag: the next tick aborts the
// epoch and starts a fresh one for it. On the eval lane a request can land
// while the epoch's last slice is out (a param moved, a JS executor settled),
// so that epoch finished on its own and the next tick started the fresh one
// with the flag still set. The tick after aborted it at its first slice, with
// nothing pending to start another: the nodes it had not reached stayed Dirty
// with nothing scheduled, a board left on an older picture until the next edit.
// On Windows, drag-release-hops caught it in 4 of 5 runs of the file (#1348).
// Here the last node is a JS executor whose param moves while it runs, and
// the park delay holds its slice open past that, as a slow box does.

import { describe, test, expect } from "./framework"
import type { NativeNodePortOutput } from "../src/magerie"

describe("a restart asked for in an epoch that finishes (#1377)", () => {
    test("the next epoch runs to its end: the node re-dirtied in flight runs again", () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const g = magerie.graph.create()!
        // One node per slice, so an epoch over four nodes needs four ticks.
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0 })!
        const ranJ: number[] = []
        try {
            // Noise and Invert run natively, in the slice: no settle, no request.
            // J (Color Adjust, no native executor) is a JS node, last in the
            // chain, so its settle lands in the epoch's last slice.
            g.addNode({ id: "N", type: "noise", x: 0, y: 0, params: { seed: 1 } })
            g.addNode({ id: "I1", type: "invert", x: 200, y: 0, params: {} })
            g.addNode({ id: "I2", type: "invert", x: 400, y: 0, params: {} })
            g.addNode({ id: "J", type: "colorAdjust", x: 600, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "N", fromPortId: "out", toNodeId: "I1", toPortId: "in" })
            g.connect({ id: "c2", fromNodeId: "I1", fromPortId: "out", toNodeId: "I2", toPortId: "in" })
            g.connect({ id: "c3", fromNodeId: "I2", fromPortId: "out", toNodeId: "J", toPortId: "in" })
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => {
                if (req.nodeId === "J") {
                    ranJ.push(ranJ.length)
                    // A param moves while its first run is out, as the app
                    // sends one: dirty, then a request, landing mid-epoch.
                    if (ranJ.length === 1) {
                        g.setNodeParams("J", { brightness: 0.25 }, ["brightness"])
                        p.markNodeDirty("J")
                        p.requestExecution()
                    }
                }
                return { outputs: [{ portId: "out", textureId: "", valueJson: "1", byteSize: 4 }] }
            })
            p.bindGraph(g.id)
            p.markNodeDirty("N")
            p.requestExecution()
            const held0 = magerie._pipelineParkDelayForTests(30)
            for (let i = 0; i < 8 && ranJ.length === 0; i++) p.tickForTests()
            const held = magerie._pipelineParkDelayForTests(0) - held0
            // Liveness: J ran once, in a slice held open, and was re-dirtied there.
            expect(ranJ.length).toBe(1)
            expect(held).toBeGreaterThan(0)
            expect(p.getNodeState("J")).toBe("dirty")
            // As many ticks as frames would run: the epoch for the move runs
            // to J. Unfixed, it aborted at its first slice and the pipeline
            // sat idle with J Dirty.
            for (let i = 0; i < 20 && p.getNodeState("J") !== "clean"; i++) p.tickForTests()
            expect(ranJ.length).toBe(2)
            expect(p.getNodeState("J")).toBe("clean")
        } finally {
            magerie._pipelineParkDelayForTests(0)
            p.release()
            g.release()
        }
    })
})
