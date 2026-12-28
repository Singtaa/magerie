// A node that answers with an error output fails as one that throws does
// (#1402). An executor that returns `{ type: "error", message }` on a port,
// rather than throwing, crossed to native as a port with no texture: the
// board read it as empty, the node stayed clean, and the message was lost (a
// Bake past its triangle cap gave blank maps with no word).
//
// Pins, on the real engine through usePipeline (the map the app reads):
//   - three unlike nodes are Errored, with their message in the errors and on
//     the chip: Color Space Decompose (a JS filter, four outputs) on an
//     unknown space, Gradient (a native executor) at width 0, and Export (an
//     I/O sink) with a Material and an Alpha both wired;
//   - the error is an answer (#936): cached, and still shown after a re-run
//     that hits the cache;
//   - the node after a failed one does not run, is not an error, and the
//     board marks it out of date;
//   - a stand-in for a read that failed for now stays a stand-in, not an
//     error: pinned in pipeline-transient-outputs.test.tsx (#936);
//   - a node with nothing wired is not an error either: no chip, and the
//     engine says which input it waits for;
//   - when each runs clean again, its error clears.

import React, { useRef } from "react"
import {
    describe, test, expect, mountTestHarness, hover, flushAll, advanceFrames, expectElement, elementExists,
} from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { DWELL_DEFAULT_MS } from "../src/tooltip"

const PAST_DWELL = DWELL_DEFAULT_MS + 220
const ALPHA_REFUSAL = "Alpha goes with an Image input. A Material writes one file per channel: unwire Alpha."
const IDS = ["n1", "d1", "g1", "x1", "ma1", "e1", "u1", "b1"]

//   n1 Noise -> d1 Color Space Decompose (an unknown space)
//   g1 Gradient (width 0) -> x1 Invert
//   n1 -> ma1 Material -> e1 Export, and n1 -> e1's Alpha
//   u1 Invert, b1 Blend: nothing wired
function boardGraph(): Graph {
    const at = (type: string, id: string, x: number, y: number) => createGraphNode({ type, x, y, id })
    const nodes = [
        // Spread out, seen at 0.6 (BOARD_VIEW): no node under another chip.
        at("noise", "n1", 40, 40),
        at("colorSpaceDecompose", "d1", 380, 40),
        at("material", "ma1", 720, 40),
        at("export", "e1", 1060, 40),
        at("invert", "u1", 1400, 40),
        at("gradient", "g1", 40, 700),
        at("invert", "x1", 380, 700),
        at("blend", "b1", 1400, 700),
    ]
    const set = (id: string, params: Record<string, unknown>) => {
        const n = nodes.find(m => m.id === id)!
        n.params = { ...n.params, ...params } as never
    }
    set("d1", { colorSpace: "not-a-space" })
    set("g1", { width: 0 })
    const wire = (id: string, from: string, fromPort: string, to: string, toPort: string) =>
        ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })
    const connections = [
        wire("c1", "n1", "out-image", "d1", "in-image"),
        wire("c2", "g1", "out-image", "x1", "in-image"),
        wire("c3", "n1", "out-image", "ma1", "in-albedo"),
        wire("c4", "ma1", "out-material", "e1", "in-material"),
        wire("c5", "n1", "out-image", "e1", "in-alpha"),
    ]
    return { nodes, connections }
}

const BOARD_VIEW = { x: 0, y: 0, scale: 0.6 }
const h: { pipe: UsePipelineResult | null } = { pipe: null }

/** A dirty mark with nothing changed: the next run's key is the same. */
function markDirty(id: string): void {
    (h.pipe!.engine as unknown as { handle: { markNodeDirty(id: string): void } }).handle.markNodeDirty(id)
}

function Harness({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    h.pipe = pipe
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} nodeErrors={pipe.nodeErrors} initialViewport={BOARD_VIEW} />
        </ContextMenuProvider>
    )
}

async function run(): Promise<void> {
    await h.pipe!.execute()
    for (let i = 0; i < 3; i++) { flushAll(); advanceFrames(1); await Promise.resolve() }
}

function tipDescription(tipId: string): string {
    hover(tipId)
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    advanceFrames(2)
    expectElement("tooltip").toBeVisible()
    return (magerie.findElementByTestId("tooltip-description") as { getText?: () => string } | null)?.getText?.() ?? ""
}

function chips(): string {
    return IDS.filter(id => elementExists(`node-error-${id}`)).join(",") || "none"
}

describe("A node that answers with an error output (#1402)", () => {
    test("is errored, in the engine's errors and on the board, for three unlike nodes", async () => {
        mountTestHarness(<Harness graph={boardGraph()} />)
        advanceFrames(3)
        await run()
        // Liveness: the board is up and the run reached every node.
        for (const id of IDS) expectElement(`node-${id}`).toBeVisible()
        const state = h.pipe!.engine.getState()
        expect(state.nodeStates.get("n1")).toBe("clean")
        expect(state.nodeStates.get("ma1")).toBe("clean")

        const errors = state.errors
        expect(errors.get("d1") ?? "").toContain("Unknown color space: not-a-space")
        expect(errors.get("g1") ?? "").toContain("invalid output dimensions")
        expect(errors.get("e1") ?? "").toBe(ALPHA_REFUSAL)
        for (const id of ["d1", "g1", "e1"]) expect(state.nodeStates.get(id)).toBe("error")
        expect(errors.get("n1") ?? "none").toBe("none")

        expect(chips()).toBe("d1,g1,e1")
        expectElement("node-error-d1").toBeInsideOf("node-title-pill-d1")
        expect(tipDescription("node-error-tip-d1")).toBe("Unknown color space: not-a-space")

        // The node after a failed one: not run into an error of its own, and
        // out of date on the board.
        expect(state.nodeStates.get("x1")).toBe("clean")
        expect(errors.get("x1") ?? "none").toBe("none")
        expectElement("node-stale-dot-x1").toBeVisible()
        expectElement("node-stale-dot-x1").toBeInsideOf("node-x1")

        // The same key again is the cached answer (#936), and still the error.
        markDirty("d1")
        await run()
        const hit = h.pipe!.engine.getState()
        expect(hit.nodeStates.get("d1")).toBe("error")
        expect(hit.errors.get("d1") ?? "").toContain("Unknown color space: not-a-space")
        expect(chips()).toBe("d1,g1,e1")

        // Each runs clean again: its error clears, and the node after it runs.
        h.pipe!.updateNodeParams("d1", { colorSpace: "hsl" } as never)
        h.pipe!.updateNodeParams("g1", { width: 64, height: 64 } as never)
        await run()
        const after = h.pipe!.engine.getState()
        // Liveness: the two ran and answered.
        expect(after.nodeStates.get("d1")).toBe("clean")
        expect(after.nodeStates.get("g1")).toBe("clean")
        expect(after.errors.has("d1")).toBe(false)
        expect(after.errors.has("g1")).toBe(false)
        expect(after.nodeStates.get("x1")).toBe("clean")
        expect(h.pipe!.engine.getWaiting().has("x1")).toBe(false)
        expect(chips()).toBe("e1")
        expect(elementExists("node-stale-dot-x1")).toBe(false)
        h.pipe!.dispose()
    })

    test("a node with nothing wired is not an error: no chip, and it says what it waits for", async () => {
        mountTestHarness(<Harness graph={boardGraph()} />)
        advanceFrames(3)
        await run()
        // Liveness: both ran (the errored nodes on the board show the run
        // reached them) and settled clean.
        expect(chips()).toBe("d1,g1,e1")
        const state = h.pipe!.engine.getState()
        expect(state.nodeStates.get("u1")).toBe("clean")
        expect(state.nodeStates.get("b1")).toBe("clean")
        expect(state.errors.get("u1") ?? "none").toBe("none")
        expect(state.errors.get("b1") ?? "none").toBe("none")
        expect(elementExists("node-error-u1")).toBe(false)
        expect(elementExists("node-error-b1")).toBe(false)

        const waiting = h.pipe!.engine.getWaiting()
        expect(JSON.stringify(waiting.get("u1"))).toBe(JSON.stringify(["in-image"]))
        expect(JSON.stringify(waiting.get("b1"))).toBe(JSON.stringify(["in-a", "in-b"]))
        // Nodes that answered do not wait.
        expect(waiting.has("n1")).toBe(false)
        expect(waiting.has("d1")).toBe(false)
        h.pipe!.dispose()
    })
})
