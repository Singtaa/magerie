// The board's in-flight strokes are one map (#820 item 4): ActiveStrokes,
// tracking key to node and session. It replaces two sets that kept the same
// fact by node and by key, set together at every begin and cleared by hand.

import { describe, test, expect } from "./framework"
import { ActiveStrokes } from "../src/node-graph/hooks"
import type { NativeStrokeSession } from "../src/canvas"
import type { DabRouterHandle } from "../src/magerie-stroke-router"

// The map

const sessionA = { canvasId: "cA" } as unknown as NativeStrokeSession
const sessionB = { canvasId: "cB" } as unknown as NativeStrokeSession

describe("ActiveStrokes: one map from tracking key to node and session", () => {
    test("nodes() is one entry per node, in begin order", () => {
        const strokes = new ActiveStrokes()
        strokes.add("B", "B", sessionB)
        strokes.add("A:L1", "A", sessionA)
        strokes.add("A:L2", "A", sessionA)
        expect(strokes.size).toBe(3)
        expect(strokes.nodes().map(s => s.nodeId)).toEqual(["B", "A"])
        expect(strokes.hasNode("A")).toBe(true)
        expect(strokes.get("A:L1")?.session).toBe(sessionA)
    })

    test("deleteNode drops the node's own key and every layer key, and no other", () => {
        const strokes = new ActiveStrokes()
        strokes.add("A", "A", sessionA)
        strokes.add("A:L1", "A", sessionA)
        strokes.add("B:L1", "B", sessionB)
        strokes.deleteNode("A")
        expect(strokes.keys()).toEqual(["B:L1"])
        expect(strokes.hasNode("A")).toBe(false)
    })

    test("an attached router sees every key added, removed and cleared", () => {
        const log: string[] = []
        const router = {
            engineAdded: (k: string) => log.push(`+${k}`),
            engineRemoved: (k: string) => log.push(`-${k}`),
            enginesCleared: () => log.push("clear"),
        } as unknown as DabRouterHandle
        const strokes = new ActiveStrokes()
        strokes.add("A:L1", "A", sessionA)
        strokes.attach(router)
        strokes.add("B", "B", sessionB)
        strokes.delete("missing")
        strokes.deleteNode("A")
        strokes.clear()
        expect(log).toEqual(["clear", "+A:L1", "+B", "-A:L1", "clear"])
    })
})
