// @census nodes
// Node Types Verification Tests
// Verifies node types: registry, creation, ports, params, and pipeline execution

import { describe, test, expect } from "./framework"
import { getNodeRegistry, NODE_CATEGORIES } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import { NODE_WIDTH } from "../src/graph-model"
import type { NodeType } from "../src/document"

// Helpers

// Derived from registry at runtime — no manual maintenance needed
function getAllNodeTypes(): NodeType[] {
    return getNodeRegistry().getAll().map(d => d.type as NodeType)
}

// Generators/inputs have no input ports
// Note: some generators now have parameter-aligned input ports for animation,
// so they're not in SOURCE_TYPES. True sources have no inputs.
const SOURCE_TYPES: NodeType[] = ["gradient", "solidColor", "time"]

// Filters have exactly 1 input, 1 output
const FILTER_TYPES: NodeType[] = ["blur", "colorAdjust", "levels", "sharpen", "transform", "invert", "threshold", "crop", "gradientMap", "tile", "hslAdjust", "normalMap", "edgeDetect", "curvature", "ambientOcclusion"]

// Blend nodes have 2+ inputs, 1 output
const BLEND_TYPES: NodeType[] = ["blend", "mask"]

// Sink nodes have 1 input, 0 outputs
const SINK_TYPES: NodeType[] = ["export"]

// Registry Tests

describe("node registry completeness", () => {
    test("all NodeParamsMap types are registered", () => {
        const registry = getNodeRegistry()
        const allTypes = getAllNodeTypes()
        // Sanity: registry is non-empty and every entry is queryable
        expect(allTypes.length).toBeGreaterThan(30)
        for (const type of allTypes) {
            expect(registry.has(type)).toBe(true)
        }
    })

    test("every node has displayName, description, category", () => {
        const registry = getNodeRegistry()
        for (const type of getAllNodeTypes()) {
            const def = registry.get(type)!
            expect(typeof def.displayName).toBe("string")
            expect(def.displayName.length).toBeGreaterThan(0)
            expect(typeof def.description).toBe("string")
            expect(def.description.length).toBeGreaterThan(0)
            expect(NODE_CATEGORIES as readonly string[]).toContain(def.category)
        }
    })

    test("register() rejects nodes with an unknown category (#64)", () => {
        // TypeScript would normally flag this at compile time via NodeCategory,
        // but the runtime guard catches cast-through-any and silent type drift
        // (e.g. if NODE_CATEGORIES is extended without updating callers).
        const bogus = {
            type: "__bogus_registry_test__",
            displayName: "Bogus",
            description: "test fixture",
            category: "MADEUP",
            ports: { inputs: [], outputs: [] },
            parameters: {},
            getDefaultParams: () => ({}),
            execute: async () => undefined,
        }
        // Cast through unknown so TS doesn't reject the test itself.
        expect(() => getNodeRegistry().register(bogus as unknown as Parameters<ReturnType<typeof getNodeRegistry>["register"]>[0]))
            .toThrow("MADEUP")
        // And confirm it wasn't partially registered.
        expect(getNodeRegistry().has("__bogus_registry_test__")).toBe(false)
    })

    test("every node has an execute function", () => {
        const registry = getNodeRegistry()
        for (const type of getAllNodeTypes()) {
            const def = registry.get(type)!
            expect(typeof def.execute).toBe("function")
        }
    })

    test("every node has getDefaultParams that returns an object", () => {
        const registry = getNodeRegistry()
        for (const type of getAllNodeTypes()) {
            const def = registry.get(type)!
            const params = def.getDefaultParams()
            expect(typeof params).toBe("object")
        }
    })

    test("categories are assigned correctly", () => {
        const registry = getNodeRegistry()
        for (const type of SOURCE_TYPES) {
            const def = registry.get(type)!
            expect(["INPUT", "GENERATORS"]).toContain(def.category)
        }
        for (const type of FILTER_TYPES) {
            expect(registry.get(type)!.category).toBe("FILTERS")
        }
        for (const type of BLEND_TYPES) {
            expect(registry.get(type)!.category).toBe("BLEND")
        }
        for (const type of SINK_TYPES) {
            expect(registry.get(type)!.category).toBe("OUTPUT")
        }
    })
})

// Node Creation Tests (createGraphNode)

describe("createGraphNode for all types", () => {
    test("every node type can be created", () => {
        for (const type of getAllNodeTypes()) {
            const node = createGraphNode({ type, x: 0, y: 0 })
            expect(node.type).toBe(type)
            expect(typeof node.id).toBe("string")
            expect(node.id.length).toBeGreaterThan(0)
        }
    })

    test("regular param nodes share the standard NODE_WIDTH", () => {
        // Regular (schema-driven) generator/filter/blend/value nodes must all
        // spawn at the one standard width — Splatter used to be 200 next to
        // Noise's 220 (user report 2026-07-09). Special bodies (Image, Text,
        // Brush, video, code, subgraph, ...) declare their own definition
        // width and are exempt. Definitions should not repeat NODE_WIDTH.
        const sample = [
            "noise", "scatter", "sdfShape", "splatterCircular", "gradient",
            "pattern", "solidColor", "blur", "hslAdjust", "levels", "bevel",
            "blend", "multiBlend", "number", "color",
        ] as const
        for (const type of sample) {
            const def = getNodeRegistry().get(type)
            expect(def?.width).toBe(undefined)
            const node = createGraphNode({ type, x: 0, y: 0 })
            expect(node.width).toBe(NODE_WIDTH)
        }
    })

    test("source nodes have 0 content inputs and 1+ outputs", () => {
        for (const type of SOURCE_TYPES) {
            const node = createGraphNode({ type, x: 0, y: 0 })
            // #505: param-driving ports (in-param-*) don't make a source a
            // consumer — only content inputs are pinned to zero.
            const contentInputs = node.inputs.filter(p => !p.id.includes("in-param-"))
            expect(contentInputs.length).toBe(0)
            expect(node.outputs.length).toBeGreaterThan(0)
        }
    })

    test("image has image input and image output", () => {
        const node = createGraphNode({ type: "image", x: 0, y: 0 })
        const imageInputs = node.inputs.filter(p => p.type === "image")
        const imageOutputs = node.outputs.filter(p => p.type === "image")
        expect(imageInputs.length).toBe(1)
        expect(imageOutputs.length).toBe(1)
    })

    test("filter nodes have 1 image input and an image primary output", () => {
        for (const type of FILTER_TYPES) {
            const node = createGraphNode({ type, x: 0, y: 0 })
            // Param-driving ports (#465 K0: `animatable: true` params
            // synthesize an aligned `in-param-<key>` numeric input) sit
            // beside the image input; only the primary surface is pinned.
            // Companion outputs (#506: crop out-size, colorKey out-matte,
            // bevel out-normal) may follow the primary image output.
            const primaryInputs = node.inputs.filter(p => !p.alignWithParam)
            expect(primaryInputs.length).toBe(1)
            expect(node.outputs.length).toBeGreaterThan(0)
            expect(primaryInputs[0].type).toBe("image")
            expect(node.outputs[0].type).toBe("image")
        }
    })

    test("blend node has 3 image inputs + the opacity param port, 1 output", () => {
        const node = createGraphNode({ type: "blend", x: 0, y: 0 })
        // in-a, in-b, in-mask + in-param-opacity (#456: opacity flagged
        // animatable so transition graphs can drive it with progress).
        expect(node.inputs.length).toBe(4)
        expect(node.inputs.some(p => p.id.endsWith("in-param-opacity"))).toBe(true)
        expect(node.outputs.length).toBe(1)
    })

    test("mask node has 2 inputs and 1 output", () => {
        const node = createGraphNode({ type: "mask", x: 0, y: 0 })
        expect(node.inputs.length).toBe(2)
        expect(node.outputs.length).toBe(1)
    })

    test("multiBlend node has 8 inputs and 1 output", () => {
        const node = createGraphNode({ type: "multiBlend", x: 0, y: 0 })
        expect(node.inputs.length).toBe(8)
        expect(node.outputs.length).toBe(1)
    })

    test("export node has 3 inputs (image + alpha + material) and 0 outputs", () => {
        const node = createGraphNode({ type: "export", x: 0, y: 0 })
        expect(node.inputs.length).toBe(3)
        expect(node.outputs.length).toBe(0)
    })

    test("brush node has shape + grain inputs and no outputs", () => {
        const node = createGraphNode({ type: "brush", x: 0, y: 0 })
        expect(node.inputs.length).toBe(2)
        expect(node.outputs.length).toBe(0)
        expect(node.inputs[0].type).toBe("image")
        expect(node.inputs[1].type).toBe("image")
    })

    test("nodes have display names as labels", () => {
        const registry = getNodeRegistry()
        for (const type of getAllNodeTypes()) {
            const node = createGraphNode({ type, x: 0, y: 0 })
            const def = registry.get(type)!
            expect(node.label).toBe(def.displayName)
        }
    })

    test("nodes with parameters get default params", () => {
        // These types have parameters
        const typesWithParams: NodeType[] = [
            "image", "noise", "gradient", "solidColor", "sdfShape", "time",
            "blur", "colorAdjust", "levels", "sharpen", "transform", "invert", "threshold", "crop",
            "blend", "mask", "export",
        ]
        const registry = getNodeRegistry()
        for (const type of typesWithParams) {
            expect(Object.keys(registry.get(type)!.parameters).length, `${type} parameter count`).toBeGreaterThan(0)
            expect(createGraphNode({ type, x: 0, y: 0 }).params, `${type} params`).toBeDefined()
        }
    })

    test("port IDs are prefixed with node ID", () => {
        for (const type of getAllNodeTypes()) {
            const node = createGraphNode({ type, x: 0, y: 0 })
            for (const port of [...node.inputs, ...node.outputs]) {
                expect(port.id.startsWith(node.id + "-")).toBe(true)
            }
        }
    })

    test("nodes have positive width and height", () => {
        for (const type of getAllNodeTypes()) {
            const node = createGraphNode({ type, x: 0, y: 0 })
            expect(node.width).toBeGreaterThan(0)
            expect(node.height).toBeGreaterThan(0)
        }
    })
})

// Text Node Tests

describe("text node", () => {
    test("has correct type and category", () => {
        const registry = getNodeRegistry()
        const def = registry.get("text")!
        expect(def.type).toBe("text")
        expect(def.category).toBe("INPUT")
        expect(def.displayName).toBe("Text")
    })

    test("has one text input and one text output", () => {
        // The input port allows upstream connections to override the editor
        // content, and enables classification as a subgraph I/O port when
        // the node is marked `exported: true`.
        const node = createGraphNode({ type: "text", x: 0, y: 0 })
        expect(node.inputs.length).toBe(1)
        expect(node.inputs[0].type).toBe("text")
        expect(node.outputs.length).toBe(1)
        expect(node.outputs[0].type).toBe("text")
    })

    test("default params have empty text and no other fields", () => {
        const node = createGraphNode({ type: "text", x: 0, y: 0 })
        const params = node.params as { text: string }
        expect(params.text).toBe("")
        expect(Object.keys(params).length).toBe(1)
    })

    test("default size is 280x240", () => {
        const node = createGraphNode({ type: "text", x: 0, y: 0 })
        expect(node.width).toBe(280)
        expect(node.height).toBe(240)
    })

    test("execute outputs text value from params when input disconnected", async () => {
        const registry = getNodeRegistry()
        const def = registry.get("text")!
        const ctx = { getInput: (_portId: string) => null } as unknown as Parameters<typeof def.execute>[1]
        const result = await def.execute({ text: "hello world" }, ctx)
        expect(result.length).toBe(1)
        expect(result[0].portId).toBe("out-text")
        expect(result[0].output.type).toBe("text")
        expect((result[0].output as { type: "text"; value: string }).value).toBe("hello world")
    })

    test("execute outputs upstream text when input connected", async () => {
        const registry = getNodeRegistry()
        const def = registry.get("text")!
        const ctx = {
            getInput: (portId: string) =>
                portId === "in-text" ? { type: "text", value: "from upstream" } : null,
        } as unknown as Parameters<typeof def.execute>[1]
        const result = await def.execute({ text: "param default" }, ctx)
        expect((result[0].output as { type: "text"; value: string }).value).toBe("from upstream")
    })
})

