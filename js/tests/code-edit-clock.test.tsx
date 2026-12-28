// A code node's commit debounce, measured on a host clock (`codeEditClock`).
//
// CodeNode commits its source 500ms after the last keystroke. On the app's
// path that is a `setTimeout`, and in the demo recorder the JS timer queue
// advances on the virtual clock AND on the wall - so the shader render in a
// `code-nodes` take updated on frames 137-139 at one settle and a frame or
// two later at another. With `codeEditClock` the debounce is "500ms of the
// HOST's clock since the last keystroke", however much timer time passes.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, type } from "./framework"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"

const CODE = "float4 main() {\n    float warm = 0.2;\n    return float4(warm, 0.3, 0.6, 1);\n}\n"

function graphWithShader(): Graph {
    const n = createGraphNode({ type: "sl", x: 40, y: 40, id: "shader" })
    return {
        nodes: [{ ...n, width: 420, height: 240, params: { ...n.params, code: CODE } }],
        connections: [],
    } as unknown as Graph
}

/** Mount a board holding one Shader node; return the code commits it emits. */
function mount(clock?: () => number): Array<string> {
    const commits: string[] = []
    const onAction = (a: NodeGraphAction) => {
        if (a.type === "paramChange" && a.paramKey === "code" && !a.interim) commits.push(String(a.value))
    }
    mountTestHarness(
        <View style={{ width: 900, height: 600 }}>
            <NodeGraph initialGraph={graphWithShader()} onAction={onAction} codeEditClock={clock} />
        </View>,
    )
    flushAll()
    return commits
}

describe("code node commit debounce on a host clock (codeEditClock)", () => {
    test("with the clock standing still, no amount of timer time commits", () => {
        let clockMs = 0
        const commits = mount(() => clockMs)
        // Liveness: the keystroke reached the editor and scheduled a commit.
        expect(type("sl-editor-shader", "9")).toBe(true)
        // Two seconds of timer queue, the host clock frozen: a take whose
        // frames render slowly looks exactly like this.
        for (let i = 0; i < 40; i++) { magerie.advanceTime(50); flushAll() }
        expect(commits).toHaveLength(0)
        // 500ms of HOST time later, it commits - with the typed text in it.
        clockMs = 500
        for (let i = 0; i < 4; i++) { magerie.advanceTime(10); flushAll() }
        expect(commits).toHaveLength(1)
        expect(commits[0].includes("9")).toBe(true)
    })

    test("just short of 500ms of host time does not commit", () => {
        let clockMs = 1000
        const commits = mount(() => clockMs)
        type("sl-editor-shader", "9")
        clockMs = 1499
        for (let i = 0; i < 10; i++) { magerie.advanceTime(20); flushAll() }
        expect(commits).toHaveLength(0)
        clockMs = 1500
        for (let i = 0; i < 4; i++) { magerie.advanceTime(10); flushAll() }
        expect(commits).toHaveLength(1)
    })

    test("with no clock it is the app's timer, unchanged", () => {
        const commits = mount(undefined)
        type("sl-editor-shader", "9")
        for (let i = 0; i < 4; i++) { magerie.advanceTime(100); flushAll() }
        expect(commits).toHaveLength(0)
        for (let i = 0; i < 3; i++) { magerie.advanceTime(100); flushAll() }
        expect(commits).toHaveLength(1)
    })
})
