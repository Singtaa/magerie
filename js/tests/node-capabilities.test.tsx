// Tests for the NodeCapabilities system (issue #115).
// Verifies that:
//   1. Each capability flag actually drives the corresponding behavior
//      (rather than being a documentation-only field)
//   2. The shared computePortLocalPosition helper handles each port-layout
//      case (explicit side, side-floating, default stack, alignWithParam)
//   3. Annotated capabilities on existing node definitions still match the
//      hardcoded type-name lists they replaced — so removing a capability
//      from a node trips a loud failure here

import { describe, test, expect } from "./framework"
import { computePortLocalPosition } from "../src/node-graph/portPosition"
import { nodeRegistry, type NodeDefinition, type NodeCapabilities } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import type { Port } from "../src/graph-model"

// Capability-driven port layout (computePortLocalPosition)

function makePort(over: Partial<Port>): Port {
    return { id: "p", name: "P", type: "image", ...over }
}

function makeNodeFixture(
    capabilities: NodeCapabilities | undefined,
    over: Partial<{
        type: string
        width: number
        height: number
        minimal: boolean
        inputs: Port[]
        outputs: Port[]
    }> = {},
) {
    const inputs: Port[] = over.inputs ?? [makePort({ id: "in" })]
    const outputs: Port[] = over.outputs ?? [makePort({ id: "out" })]
    const definition = {
        type: over.type ?? "fake",
        category: "GENERATORS" as const,
        ports: { inputs: [], outputs: [] },
        capabilities,
    } as unknown as NodeDefinition
    const node = {
        type: over.type ?? "fake",
        width: over.width ?? 200,
        height: over.height ?? 200,
        minimal: over.minimal ?? false,
        inputs,
        outputs,
    }
    return { definition, node, inputs, outputs }
}

describe("computePortLocalPosition — sideFloatingPorts", () => {
    test("with capability set: input port floats on the left, vertically centered", () => {
        const { definition, node, inputs } = makeNodeFixture({ sideFloatingPorts: true })
        const pos = computePortLocalPosition({
            port: inputs[0],
            node,
            definition,
            isOutput: false,
            primaryPorts: inputs,
        })
        expect(pos).not.toBeNull()
        // Input on the left side: x is negative (outside the body)
        expect(pos!.x).toBeLessThan(0)
        // Vertically centered: y near height/2
        expect(pos!.y).toBeCloseTo(100, 0)
    })

    test("with capability set: output port floats on the right", () => {
        const { definition, node, outputs } = makeNodeFixture({ sideFloatingPorts: true })
        const pos = computePortLocalPosition({
            port: outputs[0],
            node,
            definition,
            isOutput: true,
            primaryPorts: outputs,
        })
        expect(pos).not.toBeNull()
        expect(pos!.x).toBeGreaterThan(node.width)
        expect(pos!.y).toBeCloseTo(100, 0)
    })

    test("without capability: ports stack under the (default) header", () => {
        const { definition, node, inputs } = makeNodeFixture(undefined)
        const pos = computePortLocalPosition({
            port: inputs[0],
            node,
            definition,
            isOutput: false,
            primaryPorts: inputs,
        })
        expect(pos).not.toBeNull()
        // Input port at left edge (x = 0), under the header
        expect(pos!.x).toBe(0)
        // Header pushes y down
        expect(pos!.y).toBeGreaterThan(0)
    })

    test("minimal mode triggers side-floating regardless of capability", () => {
        const { definition, node, inputs } = makeNodeFixture(undefined, { minimal: true })
        const pos = computePortLocalPosition({
            port: inputs[0],
            node,
            definition,
            isOutput: false,
            primaryPorts: inputs,
        })
        expect(pos).not.toBeNull()
        expect(pos!.x).toBeLessThan(0)  // floats outside the body
    })
})

describe("computePortLocalPosition — suppressAutoHeader", () => {
    test("with capability set: y starts at the ports section directly", () => {
        const { definition, node, inputs } = makeNodeFixture({ suppressAutoHeader: true })
        const pos = computePortLocalPosition({
            port: inputs[0],
            node,
            definition,
            isOutput: false,
            primaryPorts: inputs,
        })
        const { definition: defWithHeader, node: nodeWithHeader, inputs: inputsWithHeader } = makeNodeFixture(undefined)
        const posWithHeader = computePortLocalPosition({
            port: inputsWithHeader[0],
            node: nodeWithHeader,
            definition: defWithHeader,
            isOutput: false,
            primaryPorts: inputsWithHeader,
        })
        // No header → port starts higher up
        expect(pos!.y).toBeLessThan(posWithHeader!.y)
    })
})

describe("computePortLocalPosition — alignWithParam returns null", () => {
    test("alignWithParam ports are caller's responsibility (need measured Y)", () => {
        const { definition, node } = makeNodeFixture(undefined)
        const port = makePort({ id: "p", alignWithParam: "myParam" })
        const pos = computePortLocalPosition({
            port,
            node,
            definition,
            isOutput: false,
            primaryPorts: [port],
        })
        expect(pos).toBeNull()
    })
})

describe("computePortLocalPosition — hasOwnPreview", () => {
    test("with capability set: ports skip the auto-preview offset", () => {
        // Generators with image output normally get the auto-preview offset.
        // hasOwnPreview opts out (the body owns its own preview area).
        const { definition: defNoPreview, node, inputs } = makeNodeFixture({ hasOwnPreview: true })
        // Add an image output so it would otherwise qualify for auto preview
        node.outputs = [makePort({ id: "out", type: "image" })]
        const def = {
            ...defNoPreview,
            ports: { inputs: [], outputs: [{ id: "out", name: "Out", type: "image" as const }] },
        } as unknown as NodeDefinition
        const posWith = computePortLocalPosition({
            port: inputs[0],
            node,
            definition: def,
            isOutput: false,
            primaryPorts: inputs,
        })

        // Same node without hasOwnPreview gets a preview offset (port pushed down)
        const defWithPreview = {
            ...def,
            capabilities: undefined,
        } as unknown as NodeDefinition
        const posWithout = computePortLocalPosition({
            port: inputs[0],
            node,
            definition: defWithPreview,
            isOutput: false,
            primaryPorts: inputs,
        })
        // hasOwnPreview removes the offset → port sits higher
        expect(posWith!.y).toBeLessThan(posWithout!.y)
    })
})

// Capability annotations match prior hardcoded type-name lists
//
// These tests pin the migration: each node type that USED to be in a special-
// case list MUST still have the matching capability set on its definition.
// Removing a capability without updating call sites would let a node type
// regress to "default" behavior silently — these tests catch that.

describe("node definitions — capability annotations", () => {
    test("image: sideFloatingPorts + autoHidePorts + userSized", () => {
        const def = nodeRegistry.get("image")
        expect(def?.capabilities?.sideFloatingPorts).toBe(true)
        expect(def?.capabilities?.autoHidePorts).toBe(true)
        expect(def?.capabilities?.userSized).toBe(true)
    })

    test("text: suppressAutoHeader + userSized", () => {
        const def = nodeRegistry.get("text")
        expect(def?.capabilities?.suppressAutoHeader).toBe(true)
        expect(def?.capabilities?.userSized).toBe(true)
    })

    test("subgraph: suppressAutoHeader", () => {
        const def = nodeRegistry.get("subgraph")
        expect(def?.capabilities?.suppressAutoHeader).toBe(true)
    })

    test("markdown: userSized", () => {
        const def = nodeRegistry.get("markdown")
        expect(def?.capabilities?.userSized).toBe(true)
    })

    test("time: timeDependent", () => {
        const def = nodeRegistry.get("time")
        expect(def?.capabilities?.timeDependent).toBe(true)
    })

    test("a typical filter (blur) has none of the special capabilities set", () => {
        // Sanity check: regular generator/filter nodes don't accidentally
        // claim capabilities they shouldn't have. If this fires, someone
        // added a capability to a default node that breaks default behavior.
        const def = nodeRegistry.get("blur")
        expect(def?.capabilities?.sideFloatingPorts).toBeFalsy()
        expect(def?.capabilities?.autoHidePorts).toBeFalsy()
        expect(def?.capabilities?.suppressAutoHeader).toBeFalsy()
        expect(def?.capabilities?.userSized).toBeFalsy()
        expect(def?.capabilities?.timeDependent).toBeFalsy()
        expect(def?.capabilities?.hasOwnPreview).toBeFalsy()
    })
})

// timeDependent — wired through the pipeline
//
// This is a structural test, not a behavioral one: timeDependent's effect
// (per-tick cache invalidation) is internal to NativePipelineEngine. We verify the
// capability is set on the right nodes and that pipeline tests covering
// playback animation pass — both prove the wiring works without poking
// engine internals from a unit test.

describe("timeDependent capability", () => {
    test("nodes that need per-tick re-execution declare timeDependent", () => {
        // The set of types that should be time-dependent. If a future node
        // legitimately joins this set, update this test alongside the
        // capability annotation — keeps the semantic intent explicit.
        // renderer2d is asserted in its own block below.
        const expected = new Set(["time"])
        for (const type of expected) {
            const def = nodeRegistry.get(type)
            expect(def?.capabilities?.timeDependent).toBe(true)
        }
    })

    test("typical generator (noise) is NOT time-dependent", () => {
        // Sanity: don't accidentally pin every generator as time-dependent
        // (would force every Noise node to re-execute every tick during
        // playback, defeating the cache).
        const def = nodeRegistry.get("noise")
        expect(def?.capabilities?.timeDependent).toBeFalsy()
    })
})

// End-to-end via createGraphNode

describe("capability-driven port layout (end-to-end)", () => {
    test("blur node's input port stacks at the top under the header", () => {
        const node = createGraphNode({ type: "blur", x: 0, y: 0 })
        const def = nodeRegistry.get("blur")
        const pos = computePortLocalPosition({
            port: node.inputs[0],
            node,
            definition: def,
            isOutput: false,
            primaryPorts: node.inputs,
        })
        expect(pos).not.toBeNull()
        // Default layout: input port at left edge (x = 0)
        expect(pos!.x).toBe(0)
        // Header pushes y > 0
        expect(pos!.y).toBeGreaterThan(0)
    })
})

// renderer2d (code cluster)

describe("renderer2d capabilities + port layout", () => {
    test("renderer2d: side-floating, suppressAutoHeader, userSized, timeDependent, hasOwnPreview (no auto-hide — ports always show)", () => {
        const def = nodeRegistry.get("renderer2d")
        expect(def?.capabilities?.sideFloatingPorts).toBe(true)
        expect(def?.capabilities?.suppressAutoHeader).toBe(true)
        expect(def?.capabilities?.userSized).toBe(true)
        expect(def?.capabilities?.timeDependent).toBe(true)
        expect(def?.capabilities?.hasOwnPreview).toBe(true)
        // Auto-hide is intentionally OFF: directive ports + Code port should
        // always be visible so the user can see what's plugged in at a glance.
        expect(def?.capabilities?.autoHidePorts).toBeFalsy()
    })

    test("renderer2d declares timeDependent (per-tick re-execution)", () => {
        expect(nodeRegistry.get("renderer2d")?.capabilities?.timeDependent).toBe(true)
    })

    test("renderer2d's input port floats on the left side", () => {
        const node = createGraphNode({ type: "renderer2d", x: 0, y: 0 })
        const def = nodeRegistry.get("renderer2d")
        const pos = computePortLocalPosition({
            port: node.inputs[0],
            node,
            definition: def,
            isOutput: false,
            primaryPorts: node.inputs,
        })
        expect(pos).not.toBeNull()
        // Side-floating: x is outside the body (negative for left/input)
        expect(pos!.x).toBeLessThan(0)
    })
})
