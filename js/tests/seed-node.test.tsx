// Seed node (nodes/io/seed): a word in, a seed number out. The hash is a
// contract: a saved board's pictures depend on it, so the values below are
// pinned, not derived.

import { describe, test, expect } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/node-graph/types"
import { seedNode, seedFromText, SEED_RANGE } from "../src/nodes/io/seed"
import { createMockContext } from "./test-helpers"

function node(id: string, type: string, params: Record<string, unknown>, inputs: Array<[string, string]>, outputs: Array<[string, string]>): ExecutableNode {
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: inputs.map(([pid, t]) => ({ id: pid, name: pid, type: t })),
        outputs: outputs.map(([pid, t]) => ({ id: pid, name: pid, type: t })),
        params,
    } as unknown as ExecutableNode
}

function wire(fromId: string, fromPort: string, toId: string, toPort: string): Connection {
    return { id: `${fromId}:${fromPort}->${toId}:${toPort}`, fromNodeId: fromId, fromPortId: fromPort, toNodeId: toId, toPortId: toPort }
}

async function run(params: { text: string }, wired?: string): Promise<number> {
    const outputs = await seedNode.execute(params, createMockContext({
        nodeId: "seed",
        getInput: (port: string) => port === "in-text" && wired !== undefined ? { type: "text", value: wired } : null,
    }))
    const out = outputs.find(o => o.portId === "out-value")?.output
    if (out?.type !== "number") throw new Error(`out-value gave ${out?.type}`)
    return out.value
}

describe("Seed node", () => {
    test("a word's seed is pinned: the same word, the same seed, everywhere", () => {
        expect(seedFromText("island")).toBe(31564)
        expect(seedFromText("magerie")).toBe(46593)
        expect(seedFromText("ÉDEN")).toBe(91427)
    })

    test("one letter changed is a new seed; case counts; spaces around do not", () => {
        expect(seedFromText("islane")).toBe(9183)
        expect(seedFromText("Island")).toBe(32364)
        expect(seedFromText("  island  ")).toBe(seedFromText("island"))
        expect(seedFromText("")).toBe(0)
        expect(seedFromText("   ")).toBe(0)
    })

    test("every seed is a whole number from 0 to 99,999", () => {
        for (const w of ["a", "b", "zz", "the quick brown fox", "0", "x".repeat(500), "🌋"]) {
            const s = seedFromText(w)
            expect(Number.isInteger(s)).toBe(true)
            expect(s >= 0 && s < SEED_RANGE).toBe(true)
        }
    })

    test("the node outputs its word's seed, and a wired word replaces the typed one", async () => {
        expect(await run({ text: "island" })).toBe(31564)
        expect(await run({ text: "island" }, "magerie")).toBe(46593)
    })

    test("on the pipeline, a Text node's word reaches a Number through the Seed node", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const text = (value: string) => node("t1", "text", { text: value }, [["in-text", "text"]], [["out-text", "text"]])
            const seed = node("s1", "seed", { text: "ignored" }, [["in-text", "text"]], [["out-value", "number"]])
            const num = node("n1", "number", { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 }, [["in-value", "number"]], [["out-value", "number"]])
            const wires = [wire("t1", "out-text", "s1", "in-text"), wire("s1", "out-value", "n1", "in-value")]
            engine.setGraph([text("island"), seed, num], wires)
            await engine.execute()
            const first = engine.getNodeOutput("n1", "out-value")
            expect(first?.type === "number" ? first.value : NaN).toBe(31564)

            engine.setGraph([text("islane"), seed, num], wires)
            await engine.execute()
            const second = engine.getNodeOutput("n1", "out-value")
            expect(second?.type === "number" ? second.value : NaN).toBe(9183)
        } finally {
            engine.dispose()
        }
    })
})
