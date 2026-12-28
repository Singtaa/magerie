// An off-main JS executor's settle lands before its park (#980).
//
// On the eval lane a JS executor posts its run to the main thread and
// returns pending; the slice relocks and records the park. Under load the
// main thread ran the post first: the settle found no park and was dropped,
// then the park was recorded and never settled. The node stayed Executing
// and everything downstream waited for good (audio-envelope-depth's Audio
// Level, behind its Video Proxy). The hook holds the slice between the
// executor's return and the relock, as a preempted worker does.

import { describe, test, expect } from "./framework"
import type { NativeNodePortOutput } from "../src/magerie"

describe("an off-main executor that settles before its park (#980)", () => {
    test("the node settles and its downstream runs", () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0 })!
        const ran: string[] = []
        try {
            p.setNativeExecutorsEnabled(false)
            g.addNode({ id: "A", type: "noise", x: 0, y: 0, params: { seed: 1 } })
            g.addNode({ id: "B", type: "invert", x: 200, y: 0, params: {} })
            g.connect({ id: "c", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" })
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => {
                ran.push(req.nodeId)
                return { outputs: [{ portId: "out", textureId: "", valueJson: "1", byteSize: 4 }] }
            })
            p.bindGraph(g.id)
            const held0 = magerie._pipelineParkDelayForTests(30)
            p.markNodeDirty("A")
            p.requestExecution()
            for (let i = 0; i < 20 && p.getNodeState("B") !== "clean"; i++) p.tickForTests()
            const held = magerie._pipelineParkDelayForTests(0) - held0

            // Liveness: a slice was held with A's settle posted to main.
            expect(held).toBeGreaterThan(0)
            expect(ran[0]).toBe("A")
            expect(p.getNodeState("A")).toBe("clean")
            expect(p.getNodeState("B")).toBe("clean")
            expect(ran).toEqual(["A", "B"])
        } finally {
            magerie._pipelineParkDelayForTests(0)
            p.release()
            g.release()
        }
    })
})
