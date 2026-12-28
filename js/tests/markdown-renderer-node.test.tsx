// Markdown Renderer node — thin terminal display tests.
// The node carries no params and emits no outputs; the rendered preview
// lives in MarkdownNode.tsx and pulls upstream text from the connected
// Text node via a NodeGraph-computed prop. See markdown-renderer-migration
// for the doc-schema split that splits old Markdown nodes into a Text +
// Renderer pair.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    elementExists,
    getElement,
} from "./framework"
import { markdownNode } from "../src/nodes/io/markdown"
import { createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import { createMockContext } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

describe("markdown renderer — node definition", () => {
    test("default params is empty (no user-facing knobs)", () => {
        const params = markdownNode.getDefaultParams()
        expect(Object.keys(params).length).toBe(0)
    })

    test("declares one text input port and zero outputs", () => {
        expect(markdownNode.ports.inputs.length).toBe(1)
        expect(markdownNode.ports.inputs[0].id).toBe("in-text")
        expect(markdownNode.ports.inputs[0].type).toBe("text")
        expect(markdownNode.ports.outputs.length).toBe(0)
    })

    test("displayName reflects the renderer role", () => {
        expect(markdownNode.displayName).toBe("Markdown")
    })

    test("declares userSized capability (resize handle in the body)", () => {
        expect(markdownNode.capabilities?.userSized).toBe(true)
    })
})

describe("markdown renderer — execute", () => {
    test("returns an empty output array (no downstream consumers)", async () => {
        const result = await markdownNode.execute(markdownNode.getDefaultParams(), createMockContext())
        expect(result).toHaveLength(0)
    })
})

describe("markdown renderer — node factory", () => {
    test("createGraphNode wires the text input + no outputs", () => {
        const node = createGraphNode({ type: "markdown", x: 0, y: 0 })
        expect(node.inputs.length).toBe(1)
        expect(node.inputs[0].type).toBe("text")
        expect(node.outputs.length).toBe(0)
    })

    test("calculateNodeMinSize returns a positive width and height", () => {
        const size = calculateNodeMinSize("markdown")
        expect(size.width).toBeGreaterThan(0)
        expect(size.height).toBeGreaterThan(0)
    })
})

describe("markdown renderer — rendered output", () => {
    test("an unwired renderer shows the empty-state hint", () => {
        const renderer = createGraphNode({ type: "markdown", x: 100, y: 100, id: "md-1", label: "Markdown" })
        const graph: Graph = { nodes: [renderer], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        expect(elementExists("markdown-empty-md-1")).toBe(true)
        expect(elementExists("markdown-display-md-1")).toBe(false)
    })

    test("a wired-but-empty Text node suppresses the empty hint", () => {
        // The hint is about wiring, not content. Once a Text node is
        // connected the user has done their part; an empty body is just
        // a not-yet-typed state, not a missing source.
        const textSource = createGraphNode({ type: "text", x: 0, y: 100, id: "txt-1", label: "Text" })
        const renderer = createGraphNode({ type: "markdown", x: 400, y: 100, id: "md-1", label: "Markdown" })
        textSource.params = { text: "" }
        const graph: Graph = {
            nodes: [textSource, renderer],
            connections: [{
                id: "c1",
                fromNodeId: "txt-1",
                fromPortId: "txt-1-out-text",
                toNodeId: "md-1",
                toPortId: "md-1-in-text",
            }],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        expect(elementExists("markdown-empty-md-1")).toBe(false)
        expect(elementExists("markdown-display-md-1")).toBe(true)
    })

    test("a Text node wired in flips the renderer to the rendered preview", () => {
        const textSource = createGraphNode({ type: "text", x: 0, y: 100, id: "txt-1", label: "Text" })
        const renderer = createGraphNode({ type: "markdown", x: 400, y: 100, id: "md-1", label: "Markdown" })
        // Seed the upstream text param so the renderer has something to show
        // without simulating typing. Connection port-ids match the doc-shape
        // (node-prefixed) so the NodeGraph helper resolves the input.
        textSource.params = { text: "# Hello\n\nSome body text." }
        const graph: Graph = {
            nodes: [textSource, renderer],
            connections: [{
                id: "c1",
                fromNodeId: "txt-1",
                fromPortId: "txt-1-out-text",
                toNodeId: "md-1",
                toPortId: "md-1-in-text",
            }],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        expect(elementExists("markdown-display-md-1")).toBe(true)
        expect(elementExists("markdown-empty-md-1")).toBe(false)
        // The renderer's content host is non-empty (markdown rendered to a
        // subtree under the display testID).
        const display = getElement("markdown-display-md-1")
        expect(display).toBeTruthy()
    })
})
