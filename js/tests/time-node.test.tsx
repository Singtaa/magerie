// Time Node Tests

import { describe, test, expect } from "./framework"
import { createGraphNode } from "../src/node-graph"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import type { NodeType, NodeParamsMap } from "../src/document"
import type { GraphNode } from "../src/node-graph/types"

function toExecutable(node: GraphNode, paramOverrides?: Record<string, unknown>): ExecutableNode {
    return {
        ...node,
        type: node.type as NodeType,
        params: { ...(node.params ?? {}), ...paramOverrides } as NodeParamsMap[NodeType],
    }
}

// Pipeline Integration Tests

describe("time node pipeline integration", () => {
    test("invalidateTimeNodes marks time nodes dirty", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const time = createGraphNode({ type: "time", x: 0, y: 0 })
        engine.setGraph([toExecutable(time)], [])
        await engine.execute()
        expect(engine.getState().nodeStates.get(time.id)).toBe("clean")

        engine.invalidateTimeNodes()
        expect(engine.getState().nodeStates.get(time.id)).toBe("dirty")
    })

    test("getTimeDrivenValues returns values when playing", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const time = createGraphNode({ type: "time", x: 0, y: 0 })
        engine.setGraph([toExecutable(time, { value: 0, speed: 1 })], [])
        engine.setIsPlaying(true)
        engine.setTime(5)
        engine.invalidateTimeNodes()
        await engine.execute()

        const driven = engine.getTimeDrivenValues()
        expect(driven.has(time.id)).toBe(true)
        expect(driven.get(time.id)!.value).toBe(5)
    })

    test("getTimeDrivenValues returns empty when not playing", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const time = createGraphNode({ type: "time", x: 0, y: 0 })
        engine.setGraph([toExecutable(time)], [])
        await engine.execute()

        const driven = engine.getTimeDrivenValues()
        expect(driven.size).toBe(0)
    })

    test("different times produce different outputs", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const time = createGraphNode({ type: "time", x: 0, y: 0 })
        engine.setGraph([toExecutable(time)], [])
        engine.setIsPlaying(true)

        engine.setTime(1)
        engine.invalidateTimeNodes()
        await engine.execute()
        const output1 = engine.getNodeOutput(time.id, "out-value")

        engine.setTime(2)
        engine.invalidateTimeNodes()
        await engine.execute()
        const output2 = engine.getNodeOutput(time.id, "out-value")

        expect(output1!.type).toBe("number")
        expect(output2!.type).toBe("number")
        expect((output1 as any).value).not.toBe((output2 as any).value)
    })
})
