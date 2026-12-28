// Tests for AGR P3.1: eval thread, paint-session deferral, epoch texture retain.

import { describe, it, expect } from "./framework"

describe("AGR P3.1: eval thread + paint-session deferral", () => {
    it("setNodePaintSessionActive is registered and tolerates empty / unknown ids", () => {
        const p = magerie.pipeline.create()!
        try {
            expect(typeof p.setNodePaintSessionActive).toBe("function")
            // The binding must not throw on the no-op paths.
            expect(() => {
                p.setNodePaintSessionActive("unknown-node-id", true)
                p.setNodePaintSessionActive("unknown-node-id", false)
                p.setNodePaintSessionActive("", true)  // empty id is a no-op
            }).not.toThrow()
        } finally {
            p.release()
        }
    })

    it("toggling a node paint session leaves the pipeline live", () => {
        const p = magerie.pipeline.create()!
        try {
            const nodeId = "node-paint-test-1"
            p.setNodePaintSessionActive(nodeId, true)
            p.setNodePaintSessionActive(nodeId, false)
            // Handle stays resolvable after the activate / deactivate cycle.
            expect(magerie.pipeline.get(p.id)).not.toBeNull()
        } finally {
            p.release()
        }
    })
})
