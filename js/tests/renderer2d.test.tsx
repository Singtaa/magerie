// Renderer2D node - thin pass-through tests.
// The execution behaviour (JS compile, directive bindings) lives on the
// JavaScript node. See javascript-node.test.tsx for the executor-side tests.

import { describe, test, expect } from "./framework"
import { renderer2dNode } from "../src/nodes/generators/renderer2d"
import { createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import type { NodeOutput } from "../src/pipeline"
import { createMockContext } from "./test-helpers"

describe("renderer2d — node definition", () => {
    test("default params is empty (resolution + viewport are upstream-owned)", () => {
        const params = renderer2dNode.getDefaultParams()
        expect(Object.keys(params).length).toBe(0)
    })

    test("declares one renderer2d input port and one image output port", () => {
        expect(renderer2dNode.ports.inputs.length).toBe(1)
        expect(renderer2dNode.ports.inputs[0].id).toBe("in-renderer2d")
        expect(renderer2dNode.ports.inputs[0].type).toBe("renderer2d")
        expect(renderer2dNode.ports.outputs.length).toBe(1)
        expect(renderer2dNode.ports.outputs[0].id).toBe("out-image")
        expect(renderer2dNode.ports.outputs[0].type).toBe("image")
    })
})

describe("renderer2d - execute dispatch (high level)", () => {
    // Dispatcher behavior is covered in detail by renderer2d-dispatch.test.tsx;
    // these two tests cover only the "missing or wrong-type input" paths
    // that are this node's own concern.

    test("returns empty when no input is connected", async () => {
        const ctx = createMockContext()
        const result = await renderer2dNode.execute(renderer2dNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("returns empty when input has wrong type", async () => {
        const upstream: NodeOutput = {
            type: "image",
            handle: { id: "h", width: 8, height: 8, refCount: 1, textureId: "x", isGPU: true },
        }
        const ctx = createMockContext({
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        const result = await renderer2dNode.execute(renderer2dNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })
})

describe("renderer2d — node factory", () => {
    test("createGraphNode wires the renderer2d input + image output", () => {
        const node = createGraphNode({ type: "renderer2d", x: 0, y: 0 })
        expect(node.inputs.length).toBe(1)
        expect(node.inputs[0].type).toBe("renderer2d")
        expect(node.outputs.length).toBe(1)
        expect(node.outputs[0].id).toContain("out-image")
        expect(node.outputs[0].type).toBe("image")
    })

    test("calculateNodeMinSize returns the declared minWidth/minHeight floor", () => {
        const size = calculateNodeMinSize("renderer2d")
        expect(size.width).toBeGreaterThanOrEqual(240)
        expect(size.height).toBeGreaterThanOrEqual(200)
    })
})
