// A node that fails to run says so, and everything after it is marked out of
// date (#881). The pipeline keeps a failing node's last good output current,
// so the board downstream kept showing it with no sign anything had failed: a
// user edited a picture that wasn't updating and couldn't tell why.
//
// Pins, on the real engine through usePipeline (the map the app reads):
//   1. the failing node shows the error chip in its title pill, and hovering
//      it gives the message without the engine's "executor threw" wording
//   2. every node a wire leads to from it shows the stale dot, "Out of date"
//   3. a node before it, and one beside it on another branch, show neither
//   4. a graph set again on the same level (an undo, a level swap) keeps both
//   5. when the node runs clean again, both clear
//   6. with a paint tool active the dot takes no hover, so a stroke started on
//      it reaches the board, as the Flipbook's does

import React, { useRef } from "react"
import {
    describe, test, expect, mountTestHarness, hover, flushAll, advanceFrames, expectElement, elementExists,
} from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode } from "../src/node-graph"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode, PortOutput, ExecutionContext } from "../src/pipeline"
import { nodeRegistry } from "../src/nodes"
import { passThroughGPUHandle } from "../src/nodes/imageHandles"
import { DWELL_DEFAULT_MS } from "../src/tooltip"
import { carbonColors } from "../src/theme"

const PAST_DWELL = DWELL_DEFAULT_MS + 220
const FAILS = "test:fails"
const MESSAGE = "Radius must be at least 1"

// A filter that throws while its Fail switch is on, the way an executor that
// hits a bad value does.
nodeRegistry.register({
    type: FAILS,
    displayName: "Fails",
    description: "Throws while Fail is on",
    category: "FILTERS",
    // A test fixture: registered at import, so it is in every shard's
    // registry; internal keeps it out of the menu other files test.
    internal: true,
    ports: { inputs: [{ id: "in-image", name: "Input", type: "image" }], outputs: [{ id: "out-image", name: "Output", type: "image" }] },
    parameters: { fail: { type: "checkbox", label: "Fail", description: "Throw", default: false } },
    getDefaultParams: () => ({ fail: false }),
    execute: async (params: { fail?: boolean }, context: ExecutionContext): Promise<PortOutput[]> => {
        if (params.fail) throw new Error(MESSAGE)
        const input = context.getInput("in-image")
        if (!input || input.type !== "image" || !input.handle.isGPU || !context.gpu) {
            return [{ portId: "out-image", output: { type: "error", message: "Missing image input" } }]
        }
        return [{ portId: "out-image", output: { type: "image", handle: passThroughGPUHandle("fails", input.handle, context.gpu) } }]
    },
} as never)

//   n1 Noise -> f1 Fails -> p1 Posterize -> i1 Invert
//            \-> x1 Invert (another branch)
function boardGraph(): Graph {
    const nodes = [
        createGraphNode({ type: "noise", x: 40, y: 60, id: "n1" }),
        createGraphNode({ type: FAILS as never, x: 300, y: 60, id: "f1" }),
        createGraphNode({ type: "posterize", x: 560, y: 60, id: "p1" }),
        createGraphNode({ type: "invert", x: 820, y: 60, id: "i1" }),
        createGraphNode({ type: "invert", x: 300, y: 420, id: "x1" }),
    ]
    const wire = (id: string, from: string, to: string) =>
        ({ id, fromNodeId: from, fromPortId: `${from}-out-image`, toNodeId: to, toPortId: `${to}-in-image` })
    return { nodes, connections: [wire("c1", "n1", "f1"), wire("c2", "f1", "p1"), wire("c3", "p1", "i1"), wire("c4", "n1", "x1")] }
}

const h: { pipe: UsePipelineResult | null } = { pipe: null }

function Harness({ graph, toolMode }: { graph: Graph; toolMode?: ToolMode }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    h.pipe = pipe
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} nodeErrors={pipe.nodeErrors} toolMode={toolMode} />
        </ContextMenuProvider>
    )
}

async function run(): Promise<void> {
    await h.pipe!.execute()
    for (let i = 0; i < 3; i++) { flushAll(); advanceFrames(1); await Promise.resolve() }
}

async function setFail(fail: boolean): Promise<void> {
    h.pipe!.updateNodeParams("f1", { fail } as never)
    await run()
}

function hud(tipId: string): { title: string; description: string } {
    hover(tipId)
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    advanceFrames(2)
    expectElement("tooltip").toBeVisible()
    const text = (id: string) => (magerie.findElementByTestId(id) as { getText?: () => string } | null)?.getText?.() ?? ""
    return { title: text("tooltip-title"), description: text("tooltip-description") }
}

/** Whether the framebuffer at the dot's centre is the accent the dot paints. */
function dotPaintsAccent(dotId: string): boolean {
    const r = magerie.findElementByTestId(dotId)!.getScreenRect()
    magerie.forceRender()
    const p = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
    const hex = carbonColors.accent.replace("#", "")
    const want = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))
    return !!p && Math.abs(p.r - want[0]) <= 12 && Math.abs(p.g - want[1]) <= 12 && Math.abs(p.b - want[2]) <= 12
}

/** Distance of the dot from its body's top-right corner, as the stale dot sits. */
function cornerInset(dotId: string, bodyId: string): number[] {
    const body = magerie.findElementByTestId(bodyId)!.getScreenRect()
    const dot = magerie.findElementByTestId(dotId)!.getScreenRect()
    return [Math.round(body.x + body.width - dot.x - dot.width), Math.round(dot.y - body.y)]
}

function marks(): string {
    const ids = ["n1", "f1", "p1", "i1", "x1"]
    const chips = ids.filter(id => elementExists(`node-error-${id}`))
    const dots = ids.filter(id => elementExists(`node-stale-dot-${id}`))
    return `error: ${chips.join(",") || "none"}; out of date: ${dots.join(",") || "none"}`
}

describe("A node that fails to run (#881)", () => {
    test("shows its error, marks what comes after it, and clears both when it runs again", async () => {
        const graph = boardGraph()
        mountTestHarness(<Harness graph={graph} />)
        advanceFrames(3)
        await run()
        // Liveness: the board is up, and the whole chain ran clean.
        for (const id of ["n1", "f1", "p1", "i1", "x1"]) expectElement(`node-${id}`).toBeVisible()
        expect(h.pipe!.engine.getState().errors.size).toBe(0)
        expect(marks()).toBe("error: none; out of date: none")

        await setFail(true)
        // Liveness: the engine has the error.
        expect(h.pipe!.engine.getState().errors.get("f1") ?? "").toContain(MESSAGE)
        expect(marks()).toBe("error: f1; out of date: p1,i1")

        expectElement("node-error-f1").toBeVisible()
        expectElement("node-error-f1").toBeInsideOf("node-title-pill-f1")
        expectElement("node-error-label-f1").toMeetWCAG("AA")
        expect(hud("node-error-tip-f1")).toEqual({ title: "Error", description: MESSAGE })

        for (const id of ["p1", "i1"]) {
            // The dot sits under its own hover target, as in node-stale-dot.
            expectElement(`node-stale-dot-${id}-tip`).toBeVisible()
            expectElement(`node-stale-dot-${id}`).toBeInsideOf(`node-stale-dot-${id}-tip`)
            expectElement(`node-stale-dot-${id}`).toHaveRect({ width: 7, height: 7 })
            expect(cornerInset(`node-stale-dot-${id}`, `node-${id}`)).toEqual([6, 6])
            expect(dotPaintsAccent(`node-stale-dot-${id}`)).toBe(true)
        }
        expect(hud("node-stale-dot-p1-tip")).toEqual({
            title: "Out of date",
            description: "A node before it has an error, so this is its last good result",
        })

        // The same graph set again, as an undo or a level swap sets it.
        h.pipe!.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
        for (let i = 0; i < 3; i++) { flushAll(); advanceFrames(1) }
        expect(marks()).toBe("error: f1; out of date: p1,i1")

        await setFail(false)
        // Liveness: it ran, and the engine has no error left.
        expect(h.pipe!.engine.getState().errors.size).toBe(0)
        expect(marks()).toBe("error: none; out of date: none")
        h.pipe!.dispose()
    })

    test("with a paint tool active, the dot takes no hover", async () => {
        mountTestHarness(<Harness graph={boardGraph()} toolMode="brush" />)
        advanceFrames(3)
        await run()
        await setFail(true)
        // Liveness: the dot is drawn.
        expect(marks()).toBe("error: f1; out of date: p1,i1")
        const r = magerie.findElementByTestId("node-stale-dot-p1")!.getScreenRect()
        expect(magerie.hitTestAt(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))).not.toBe("node-stale-dot-p1-tip")
        h.pipe!.dispose()
    })
})
