// Settles reach JS in the order the pipeline made them (#1513).
//
// The eval thread posts a slice's settles to main as a batch; a settle made
// on main delivers at once, but only after the batches still in the queue.
// Were it first, the older batch would land on top: mid-drag a node would go
// back to the picture before, and keep it if nothing ran it again.

import { describe, test, expect } from "./framework"
import type { NativeNodePortOutput } from "../src/magerie"

describe("settles arrive in the order they were made (#1513)", () => {
    test("a slice's batch still in the queue lands before a newer settle on main, never after it", () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0 })!
        const got: string[] = []
        const showSeed = (seed: number) => {
            g.setNodeParams("A", { seed })
            p.markNodeDirty("A")
        }
        try {
            p.setNativeExecutorsEnabled(false)
            g.addNode({ id: "A", type: "noise", x: 0, y: 0, params: { seed: 1 } })
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => (
                { outputs: [{ portId: "out", textureId: "", valueJson: String((JSON.parse(req.paramsJson) as { seed: number }).seed), byteSize: 4 }] }
            ))
            p.setBatchCallback((batch) => {
                for (const rec of batch) got.push(`${rec.outputs[0]?.valueJson}${rec.fromCache ? " cached" : ""}`)
            })
            p.bindGraph(g.id)
            p.markNodeDirty("A")
            p.execute()
            showSeed(2)
            p.execute()
            expect(got).toEqual(["1", "2"])

            // Back to 1: the worker takes it from the cache and posts it.
            showSeed(1)
            p.requestExecution()
            expect(p._submitSliceForTests()).toBe(true)
            // Liveness: it is made, and still waiting for main.
            expect(p.getNodeState("A")).toBe("clean")
            expect(got).toEqual(["1", "2"])

            showSeed(3)
            p.execute()
            p.tickForTests()
            expect(got).toEqual(["1", "2", "1 cached", "3"])
        } finally {
            p.setBatchCallback(null)
            p.release()
            g.release()
        }
    })
})
