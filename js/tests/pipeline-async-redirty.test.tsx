// A node re-dirtied while its async executor runs stays dirty (#1315).
//
// CompleteAsyncNode re-derived the settled node's key from its current
// inputs and set it Clean on a match. An upstream re-dirtied by the same
// change still holds its old output until it runs again, so the key matched:
// the node went Clean on the old input, the upstream then produced a new
// output, and nothing re-ran the node. On a board, a drag could leave an end
// on a picture no parameter set gives, until the next edit.

import { describe, test, expect } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import type { NodeResolver, ExecutableNode, NodeOutput } from "../src/pipeline"

function image(textureId: string): NodeOutput {
    return { type: "image", handle: { id: textureId, width: 8, height: 8, refCount: 1, textureId, isGPU: true } }
}

function texOf(out: NodeOutput | null | undefined): string | null {
    return out?.type === "image" ? (out.handle as { textureId?: string }).textureId ?? null : null
}

function asNode(n: { id: string, type: string, params?: Record<string, unknown> }): ExecutableNode {
    return { id: n.id, type: n.type, params: n.params ?? {} } as unknown as ExecutableNode
}

/** "src" outputs tex-A-<v>; "held" reads its input, parks until released
 *  when `hold` is set, and outputs tex-B(<input>). `fail` makes it fail. */
function heldBoard() {
    const runs: string[] = []
    const gate = { hold: false, fail: false, release: () => {} }
    const resolver: NodeResolver = {
        getDefinition: (type) => {
            if (type === "src") return {
                ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                execute: (p: { v?: number }) => Promise.resolve([{ portId: "out", output: image(`tex-A-${p.v ?? 0}`) }]),
            } as never
            if (type === "held") return {
                ports: { inputs: [{ id: "in", type: "image" }], outputs: [{ id: "out", type: "image" }] },
                execute: async (_p: unknown, ctx: { getInput(id: string): NodeOutput | null }) => {
                    const input = texOf(ctx.getInput("in")) ?? "none"
                    runs.push(input)
                    if (gate.hold) {
                        gate.hold = false
                        const fail = gate.fail
                        await new Promise<void>(r => { gate.release = r })
                        if (fail) throw new Error("held failure")
                    }
                    return [{ portId: "out", output: image(`tex-B(${input})`) }]
                },
            } as never
            return undefined
        },
    }
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
    engine.setGraph(
        [asNode({ id: "A", type: "src", params: { v: 1 } }), asNode({ id: "B", type: "held" })],
        [{ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" }],
    )
    return { engine, runs, gate }
}

/** Lets the released executor's promise chain settle into the pipeline. */
async function settleMicrotasks(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe("a node re-dirtied while its async executor runs stays dirty (#1315)", () => {
    test("the settle keeps it dirty and the next pass runs it on the new input", async () => {
        const { engine, runs, gate } = heldBoard()
        try {
            gate.hold = true
            await engine.execute()
            expect(runs).toEqual(["tex-A-1"])
            expect(engine.getState().nodeStates.get("B")).toBe("executing")

            engine.updateNodeParams("A", { v: 2 } as never)
            gate.release()
            await settleMicrotasks()
            // The result it computed is shown; the node is still owed a run.
            expect(texOf(engine.getNodeOutput("B", "out"))).toBe("tex-B(tex-A-1)")
            expect(engine.getState().nodeStates.get("B")).toBe("dirty")

            await engine.execute()
            expect(runs).toEqual(["tex-A-1", "tex-A-2"])
            expect(texOf(engine.getNodeOutput("B", "out"))).toBe("tex-B(tex-A-2)")
            expect(engine.getState().nodeStates.get("B")).toBe("clean")
        } finally { engine.dispose() }
    })

    test("a failure settled after the re-dirty does not stick either", async () => {
        const { engine, runs, gate } = heldBoard()
        try {
            gate.hold = true
            gate.fail = true
            await engine.execute()
            engine.updateNodeParams("A", { v: 2 } as never)
            gate.release()
            await settleMicrotasks()
            expect(engine.getState().nodeStates.get("B")).toBe("dirty")

            await engine.execute()
            expect(runs).toEqual(["tex-A-1", "tex-A-2"])
            expect(texOf(engine.getNodeOutput("B", "out"))).toBe("tex-B(tex-A-2)")
        } finally { engine.dispose() }
    })

    test("liveness: with no change during the run, the settle leaves it clean", async () => {
        const { engine, runs, gate } = heldBoard()
        try {
            gate.hold = true
            await engine.execute()
            gate.release()
            await settleMicrotasks()
            expect(engine.getState().nodeStates.get("B")).toBe("clean")
            expect(texOf(engine.getNodeOutput("B", "out"))).toBe("tex-B(tex-A-1)")
            await engine.execute()
            expect(runs).toEqual(["tex-A-1"])
        } finally { engine.dispose() }
    })
})
