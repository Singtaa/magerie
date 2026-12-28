// Port Manifest Tests
// The ports a wrapper derives from its inside (reconcileSubgraphSlots): each
// exported primitive is an input or an output by its connection state.

import { describe, test, expect } from "./framework"
import { reconcileSubgraphSlots } from "../src/board"
import { isValidFilterSubgraph } from "../src/nodes"
import type { GraphNode, Connection } from "../src/graph-model"
import type { PortType } from "../src/graph-model"

// Minimal GraphNode factory for tests
function node(props: {
    id: string
    type: string
    label?: string
    x?: number
    y?: number
    params?: Record<string, unknown>
    exported?: boolean
}): GraphNode {
    return {
        id: props.id,
        type: props.type,
        x: props.x ?? 0,
        y: props.y ?? 0,
        label: props.label ?? props.id,
        inputs: [],
        outputs: [],
        params: props.params,
        exported: props.exported,
    }
}

function conn(fromNodeId: string, fromPortId: string, toNodeId: string, toPortId: string): Connection {
    return { id: `c-${fromNodeId}-${toNodeId}`, fromNodeId, fromPortId, toNodeId, toPortId }
}

/** The ports of a wrapper that had none. */
function portsOf(board: { nodes: GraphNode[]; connections: Connection[] }) {
    return reconcileSubgraphSlots(board, { portSlots: [], assetSlots: [] }).portSlots
        .map(s => ({ id: s.nodeId, name: s.label, type: s.type, direction: s.direction }))
}

describe("a wrapper's ports: exported primitives", () => {
    test("classifies exported Number with output-only as INPUT", () => {
        const nodes = [
            node({ id: "n1", type: "number", params: { mode: "scalar" }, exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("n1", "out-value", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })

        expect(manifest.length).toBe(1)
        expect(manifest[0].id).toBe("n1")
        expect(manifest[0].direction).toBe("input")
        expect(manifest[0].type).toBe("number")
    })

    test("classifies exported Number with input-only as OUTPUT", () => {
        const nodes = [
            node({ id: "src", type: "math" }),
            node({ id: "n1", type: "number", params: { mode: "scalar" }, exported: true }),
        ]
        const connections = [conn("src", "out-result", "n1", "in-value")]
        const manifest = portsOf({ nodes, connections })

        expect(manifest.length).toBe(1)
        expect(manifest[0].id).toBe("n1")
        expect(manifest[0].direction).toBe("output")
    })

    test("ignores exported primitive with both ports connected", () => {
        const nodes = [
            node({ id: "src", type: "math" }),
            node({ id: "n1", type: "number", params: { mode: "scalar" }, exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [
            conn("src", "out-result", "n1", "in-value"),
            conn("n1", "out-value", "sink", "in-param-a"),
        ]
        const manifest = portsOf({ nodes, connections })

        expect(manifest.length).toBe(0)
    })

    test("ignores exported primitive with no connections", () => {
        const nodes = [
            node({ id: "n1", type: "number", params: { mode: "scalar" }, exported: true }),
        ]
        const manifest = portsOf({ nodes, connections: [] })
        expect(manifest.length).toBe(0)
    })

    test("ignores non-exported primitive even when wired", () => {
        const nodes = [
            node({ id: "n1", type: "number", params: { mode: "scalar" }, exported: false }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("n1", "out-value", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest.length).toBe(0)
    })

    test("Number node mode determines port type (vec2)", () => {
        const nodes = [
            node({ id: "v", type: "number", params: { mode: "vec2" }, exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        // The vec2 mode uses "out-vec2" port id
        const connections = [conn("v", "out-vec2", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })

        expect(manifest.length).toBe(1)
        expect(manifest[0].type).toBe("vector2")
    })

    test("Number node mode determines port type (vec3)", () => {
        const nodes = [
            node({ id: "v", type: "number", params: { mode: "vec3" }, exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("v", "out-vec3", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].type).toBe("vector3")
    })

    test("Number node mode determines port type (vec4)", () => {
        const nodes = [
            node({ id: "v", type: "number", params: { mode: "vec4" }, exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("v", "out-vec4", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].type).toBe("vector4")
    })

    test("Color node has color port type", () => {
        const nodes = [
            node({ id: "c", type: "color", exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("c", "out-color", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].type).toBe("color")
    })

    test("Boolean node has number port type", () => {
        const nodes = [
            node({ id: "b", type: "boolean", exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("b", "out-value", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].type).toBe("number")
    })

    test("Text node has text port type", () => {
        const nodes = [
            node({ id: "t", type: "text", exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("t", "out-text", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].type).toBe("text")
    })

    test("Image node has image port type", () => {
        const nodes = [
            node({ id: "i", type: "image", exported: true }),
            node({ id: "sink", type: "blur" }),
        ]
        const connections = [conn("i", "out-image", "sink", "in-image")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].type).toBe("image")
    })

    test("orders exported primitives by Y position (top to bottom)", () => {
        const nodes = [
            node({ id: "bottom", type: "number", y: 200, label: "Bottom", exported: true }),
            node({ id: "top", type: "number", y: 0, label: "Top", exported: true }),
            node({ id: "middle", type: "number", y: 100, label: "Middle", exported: true }),
            node({ id: "sink-a", type: "math" }),
            node({ id: "sink-b", type: "math" }),
            node({ id: "sink-c", type: "math" }),
        ]
        const connections = [
            conn("top", "out-value", "sink-a", "in-param-a"),
            conn("middle", "out-value", "sink-b", "in-param-a"),
            conn("bottom", "out-value", "sink-c", "in-param-a"),
        ]
        const manifest = portsOf({ nodes, connections })

        expect(manifest.length).toBe(3)
        expect(manifest[0].id).toBe("top")
        expect(manifest[1].id).toBe("middle")
        expect(manifest[2].id).toBe("bottom")
    })

    test("uses node label as port name", () => {
        const nodes = [
            node({ id: "n1", type: "number", label: "My Custom Name", exported: true }),
            node({ id: "sink", type: "math" }),
        ]
        const connections = [conn("n1", "out-value", "sink", "in-param-a")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest[0].name).toBe("My Custom Name")
    })

    test("locked Image is never classified as INPUT (external value would be discarded)", () => {
        // An exported Image with locked=true would silently drop any external
        // value that gets injected by executeSubgraph. The classifier prevents
        // this by returning "ignored" instead of "input".
        const nodes = [
            node({ id: "img", type: "image", params: { locked: true }, exported: true }),
            node({ id: "sink", type: "blur" }),
        ]
        const connections = [conn("img", "out-image", "sink", "in-image")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest.length).toBe(0)
    })

    test("unlocked Image IS classified as INPUT when only output connected", () => {
        const nodes = [
            node({ id: "img", type: "image", params: { locked: false }, exported: true }),
            node({ id: "sink", type: "blur" }),
        ]
        const connections = [conn("img", "out-image", "sink", "in-image")]
        const manifest = portsOf({ nodes, connections })
        expect(manifest.length).toBe(1)
        expect(manifest[0].direction).toBe("input")
    })

    test("locked Image can still be OUTPUT (input connected, output disconnected)", () => {
        const nodes = [
            node({ id: "src", type: "noise" }),
            node({ id: "img", type: "image", params: { locked: true }, exported: true }),
        ]
        const connections = [conn("src", "out-image", "img", "in-image")]
        const manifest = portsOf({ nodes, connections })
        // Locked classifier restriction only applies to INPUT, not OUTPUT.
        expect(manifest.length).toBe(1)
        expect(manifest[0].direction).toBe("output")
    })
})

// isValidFilterSubgraph — filter validation rules

function manifestEntry(type: PortType, direction: "input" | "output", id = "x") {
    return { id, name: id, type, direction }
}

describe("isValidFilterSubgraph: relaxed filter rules", () => {
    test("passes with exactly 1 image output and 1 image input (classic filter)", () => {
        const manifest = [
            manifestEntry("image", "input", "i"),
            manifestEntry("image", "output", "o"),
        ]
        expect(isValidFilterSubgraph(manifest)).toBe(true)
    })

    test("passes with exactly 1 image output and 0 image inputs (generator)", () => {
        const manifest = [manifestEntry("image", "output", "o")]
        expect(isValidFilterSubgraph(manifest)).toBe(true)
    })

    test("fails with 0 image outputs", () => {
        const manifest = [manifestEntry("image", "input", "i")]
        expect(isValidFilterSubgraph(manifest)).toBe(false)
    })

    test("fails with 2 image outputs", () => {
        const manifest = [
            manifestEntry("image", "output", "o1"),
            manifestEntry("image", "output", "o2"),
        ]
        expect(isValidFilterSubgraph(manifest)).toBe(false)
    })

    test("fails with 2 image inputs even if 1 image output", () => {
        const manifest = [
            manifestEntry("image", "input", "i1"),
            manifestEntry("image", "input", "i2"),
            manifestEntry("image", "output", "o"),
        ]
        expect(isValidFilterSubgraph(manifest)).toBe(false)
    })

    test("passes with extra non-image ports (they're ignored during filter execution)", () => {
        const manifest = [
            manifestEntry("image", "input", "i"),
            manifestEntry("image", "output", "o"),
            manifestEntry("number", "input", "strength"),
            manifestEntry("color", "input", "tint"),
            manifestEntry("number", "output", "meta"),
        ]
        expect(isValidFilterSubgraph(manifest)).toBe(true)
    })

    test("fails with empty manifest", () => {
        expect(isValidFilterSubgraph([])).toBe(false)
    })
})
