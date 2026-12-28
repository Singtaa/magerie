// Text node tests.
// The Text node is a plain-text pad
// with no directive parsing, no syntax highlighting, no dynamic ports.

import { describe, test, expect } from "./framework"
import { textNode } from "../src/nodes/io/text"
import { createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import { createMockContext } from "./test-helpers"

describe("text - node definition", () => {
    test("default params is just an empty text string", () => {
        const params = textNode.getDefaultParams()
        expect(params.text).toBe("")
        expect(Object.keys(params).length).toBe(1)
    })

    test("one text input + one text output port", () => {
        expect(textNode.ports.inputs.length).toBe(1)
        expect(textNode.ports.inputs[0].id).toBe("in-text")
        expect(textNode.ports.inputs[0].type).toBe("text")
        expect(textNode.ports.outputs.length).toBe(1)
        expect(textNode.ports.outputs[0].id).toBe("out-text")
        expect(textNode.ports.outputs[0].type).toBe("text")
    })
})

describe("text - execute", () => {
    test("emits the text param as plain text output when no upstream is connected", async () => {
        const ctx = createMockContext()
        const result = await textNode.execute({ text: "hello" }, ctx)
        const out = result[0].output
        expect(out.type).toBe("text")
        if (out.type === "text") {
            expect(out.value).toBe("hello")
            expect(out.language).toBeUndefined()
            expect(out.bindings).toBeUndefined()
        }
    })

    test("upstream in-text input replaces the node's own value", async () => {
        const ctx = createMockContext({
            getInput: (id) => id === "in-text"
                ? { type: "text", value: "from upstream" }
                : null,
        })
        const result = await textNode.execute({ text: "ignored" }, ctx)
        const out = result[0].output
        expect(out.type).toBe("text")
        if (out.type === "text") {
            expect(out.value).toBe("from upstream")
        }
    })
})

describe("text - node factory", () => {
    test("createGraphNode wires the static in-text input port", () => {
        const node = createGraphNode({ type: "text", x: 0, y: 0 })
        expect(node.inputs.length).toBe(1)
        expect(node.inputs[0].id).toBe(`${node.id}-in-text`)
        expect(node.inputs[0].type).toBe("text")
    })

    test("calculateNodeMinSize returns the declared floor", () => {
        const size = calculateNodeMinSize("text")
        expect(size.width).toBeGreaterThan(0)
        expect(size.height).toBeGreaterThan(0)
    })
})
