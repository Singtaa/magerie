// Default Destination/Source Drag-Out Tests
//
// Verifies that dragging a port into empty space spawns a default node and
// wires a connection in a single addNodeWithConnection composite action:
//   - output port drag → default DESTINATION node (per-port override or
//     type-level default), connection source → new node
//   - input port drag → default SOURCE node, connection new node → source,
//     from an empty input; a held input's wire is let go, nothing made
//     (wire-dragoff-input.test.tsx)

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, expectElement, elementExists, click, getText } from "./framework"
import { NodeGraph, useGraphActions, useUndoState, isUndoableAction } from "../src/node-graph"
import type { Graph, GraphNode, Connection as ConnectionData, NodeGraphAction } from "../src/node-graph/types"
import { PORT_TYPE_DEFAULTS, getPortTypeDefault, PORT_TYPE_SOURCE_DEFAULTS, getPortTypeSourceDefault } from "../src/nodes"
import { getPortLocalOffset, createGraphNode } from "../src/node-graph/nodeFactory"
import { dragPortTo, releaseDrag } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeRegistry, wireRules } from "../src/nodes"
import { portTakesType, portTakerOf } from "../src/graph-model"
import { releaseAllScenes } from "../src/scene"
import { RIG_SOURCE, registerRigSource, unregisterRigSource } from "./rig-source"

// Minimal hand-crafted source node with a single typed output.
// Uses a registered node type so the registry lookup can find a definition
// (needed for per-port override resolution).
function makeSourceGraph(opts: {
    type: string
    outputId: string
    outputType: GraphNode["outputs"][number]["type"]
    x?: number
    y?: number
}): Graph {
    return {
        nodes: [{
            id: "source",
            type: opts.type,
            x: opts.x ?? 100,
            y: opts.y ?? 100,
            width: 200,
            height: 120,
            label: "Source",
            inputs: [],
            outputs: [{ id: opts.outputId, name: "Out", type: opts.outputType }],
        }],
        connections: [],
    }
}

// Find the composite action emitted by the drag-out flow.
function findCompositeAction(actions: NodeGraphAction[]) {
    return actions.find(a => a.type === "addNodeWithConnection") as
        Extract<NodeGraphAction, { type: "addNodeWithConnection" }> | undefined
}

describe("Default destination drag-out: port-type defaults", () => {
    test("image output creates an image node", () => {
        const graph = makeSourceGraph({ type: "solidColor", outputId: "out-image", outputType: "image" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-image", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("image")
        expect(composite.connection.fromNodeId).toBe("source")
        expect(composite.connection.fromPortId).toBe("out-image")
        expect(composite.connection.toNodeId).toBe(composite.node.id)
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-image`)
    })

    test("number output creates a number node in scalar mode", () => {
        const graph = makeSourceGraph({ type: "time", outputId: "out-value", outputType: "number" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-value", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        const params = composite.node.params as { mode?: string } | undefined
        expect(params?.mode).toBe("scalar")
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-value`)
    })

    test("color output creates a color node", () => {
        const graph = makeSourceGraph({ type: "colorPalette", outputId: "out-color-1", outputType: "color" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-color-1", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("color")
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-color`)
    })

    test("text output creates a text node", () => {
        const graph = makeSourceGraph({ type: "text", outputId: "out-text", outputType: "text" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-text", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("text")
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-text`)
    })

    test("a video output drag spawns a Video Monitor", () => {
        const graph = makeSourceGraph({ type: "flipbook", outputId: "out-video", outputType: "video" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-video", 700, 450)).toBe(true)
        releaseDrag(700, 450)
        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        expect(composite?.node.type).toBe("videoMonitor")
    })

    test("an output with no default (any) never cancels silently: the Omni menu opens on the nodes that take it, nothing made yet", () => {
        // `any` fits every input, so no node is the obvious one: the user
        // chooses, as on Alt+release.
        const graph = makeSourceGraph({ type: "subgraph", outputId: "out-any", outputType: "any" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => actions.push(a)} />)
        magerie.flushLayout()

        expect(elementExists("omni-menu")).toBe(false)
        expect(dragPortTo("source", "out-any", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        expect(elementExists("omni-menu")).toBe(true)
        expect(getText("omni-wire-label").startsWith("Nodes that take")).toBe(true)
        expect(findCompositeAction(actions)).toBeUndefined()
    })

})

// Minimal hand-crafted node with a single typed input (no outputs) for the
// input-side drag-out flow.
function makeSinkGraph(opts: {
    type: string
    inputId: string
    inputType: GraphNode["inputs"][number]["type"]
}): Graph {
    return {
        nodes: [{
            id: "sink",
            type: opts.type,
            x: 400, y: 100,
            width: 200, height: 120,
            label: "Sink",
            inputs: [{ id: opts.inputId, name: "In", type: opts.inputType }],
            outputs: [],
        }],
        connections: [],
    }
}

describe("Default source drag-out: input-port spawns", () => {
    test("image input creates an image node wired new-node → input", () => {
        const graph = makeSinkGraph({ type: "blur", inputId: "in-image", inputType: "image" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-image", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("image")
        // Reversed direction: the SPAWNED node is the connection source.
        expect(composite.connection.fromNodeId).toBe(composite.node.id)
        expect(composite.connection.fromPortId).toBe(`${composite.node.id}-out-image`)
        expect(composite.connection.toNodeId).toBe("sink")
        expect(composite.connection.toPortId).toBe("in-image")
        expect(composite.removeConnectionId).toBeUndefined()
    })

    test("number input creates a number node in scalar mode", () => {
        const graph = makeSinkGraph({ type: "blur", inputId: "in-amount", inputType: "number" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-amount", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        expect(composite.connection.fromPortId).toBe(`${composite.node.id}-out-value`)
        expect(composite.connection.toPortId).toBe("in-amount")
    })

    test("a Video Monitor's video input creates a Video Proxy wired new-node → input", () => {
        // The interaction half of the 2026-09-16 source-default repoint. The
        // registry-shape test below pins the mapping; this drives the real
        // drag so a default that resolves but never spawns still fails.
        const graph = makeSinkGraph({ type: "videoMonitor", inputId: "in-video", inputType: "video" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-video", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("videoProxy")
        expect(composite.connection.fromNodeId).toBe(composite.node.id)
        expect(composite.connection.fromPortId).toBe(`${composite.node.id}-out-video`)
        expect(composite.connection.toNodeId).toBe("sink")
        expect(composite.connection.toPortId).toBe("in-video")

        // And it arrives EMPTY - no file, the same node the palette makes.
        // That is the intended behaviour. Asserted on the node the
        // drag actually committed, not on the table's absent initialParams.
        const params = composite.node.params as Record<string, unknown>
        const fresh = createGraphNode({ type: "videoProxy", x: 0, y: 0 }).params as Record<string, unknown>
        expect(params.sourcePath).toBe("")
        expect(params.sourceGuid).toBe("")
        expect(params.duration).toBe(0)
        expect(JSON.stringify(params)).toBe(JSON.stringify(fresh))
    })

    test("vector2 input creates a number node pre-configured to vec2 mode", () => {
        const graph = makeSinkGraph({ type: "blur", inputId: "in-vec", inputType: "vector2" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-vec", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        const params = composite.node.params as { mode?: string } | undefined
        expect(params?.mode).toBe("vec2")
        expect(composite.connection.fromPortId).toBe(`${composite.node.id}-out-vec2`)
    })

    test("directive-manifest input seeds the spawned node's label and value", () => {
        // Script nodes publish //@input directives via params.portManifest.
        // Dragging such an input out should name the spawned source node after
        // the port and pre-load the directive's declared default, not the node
        // type's generic default. (Node type is irrelevant to the mechanism —
        // the manifest drives it — so the harness reuses the simple sink.)
        const graph = makeSinkGraph({ type: "blur", inputId: "in-highlight", inputType: "color" })
        graph.nodes[0].inputs[0].name = "highlight"
        graph.nodes[0].params = {
            portManifest: [{ name: "highlight", type: "color", default: [1, 0.831372549, 0, 1] }],
        }
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-highlight", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("color")
        expect(composite.node.label).toBe("highlight")
        expect((composite.node.params as { color?: string })?.color).toBe("#ffd400")
    })

    test("directive-manifest float input seeds the number node's value", () => {
        const graph = makeSinkGraph({ type: "blur", inputId: "in-speed", inputType: "number" })
        graph.nodes[0].inputs[0].name = "speed"
        graph.nodes[0].params = {
            portManifest: [{ name: "speed", type: "float", default: [1.5], min: 0.2, max: 3 }],
        }
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-speed", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        expect(composite.node.label).toBe("speed")
        expect((composite.node.params as { value?: number })?.value).toBe(1.5)
    })

    test("input drag off a held input lets its wire go and makes nothing", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "upstream",
                    type: "solidColor",
                    x: 100, y: 100,
                    width: 200, height: 120,
                    label: "Upstream",
                    inputs: [],
                    outputs: [{ id: "out-image", name: "Out", type: "image" }],
                },
                {
                    id: "sink",
                    type: "blur",
                    x: 400, y: 100,
                    width: 200, height: 120,
                    label: "Sink",
                    inputs: [{ id: "in-image", name: "In", type: "image" }],
                    outputs: [],
                },
            ],
            connections: [{
                id: "conn-old",
                fromNodeId: "upstream",
                fromPortId: "out-image",
                toNodeId: "sink",
                toPortId: "in-image",
            }],
        }
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("sink", "in-image", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        // A disconnect gesture: no source is made.
        expect(findCompositeAction(actions)).toBeUndefined()
        expect(actions.some(a => a.type === "removeConnections" && a.connectionIds.includes("conn-old"))).toBe(true)
    })

    test("an input with no source default (renderer2d) never cancels silently: the Omni menu opens on the nodes that feed it", () => {
        const graph = makeSinkGraph({ type: "renderer2d", inputId: "in-renderer2d", inputType: "renderer2d" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => actions.push(a)} />)
        magerie.flushLayout()

        expect(elementExists("omni-menu")).toBe(false)
        expect(dragPortTo("sink", "in-renderer2d", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        expect(elementExists("omni-menu")).toBe(true)
        expect(getText("omni-wire-label").startsWith("Nodes that feed")).toBe(true)
        expect(findCompositeAction(actions)).toBeUndefined()
    })
})

describe("Default destination drag-out: registry shape", () => {
    test("PORT_TYPE_DEFAULTS covers image, number, vector2-4, color, text", () => {
        expect(getPortTypeDefault("image")?.nodeType).toBe("image")
        expect(getPortTypeDefault("number")?.nodeType).toBe("number")
        expect(getPortTypeDefault("vector2")?.nodeType).toBe("number")
        expect(getPortTypeDefault("vector3")?.nodeType).toBe("number")
        expect(getPortTypeDefault("vector4")?.nodeType).toBe("number")
        expect(getPortTypeDefault("color")?.nodeType).toBe("color")
        expect(getPortTypeDefault("text")?.nodeType).toBe("text")
    })

    test("vector modes carry initialParams so multi-modal ports render correctly", () => {
        expect(getPortTypeDefault("vector2")?.initialParams).toEqual({ mode: "vec2" })
        expect(getPortTypeDefault("vector3")?.initialParams).toEqual({ mode: "vec3" })
        expect(getPortTypeDefault("vector4")?.initialParams).toEqual({ mode: "vec4" })
    })

    test("video drags out to a Video Monitor; any has no default", () => {
        expect(getPortTypeDefault("video")?.nodeType).toBe("videoMonitor")
        expect(getPortTypeDefault("video")?.inputPortId).toBe("in-video")
        expect(getPortTypeDefault("any")).toBeNull()
    })

    test("PORT_TYPE_DEFAULTS object is accessible for iteration", () => {
        // Used by tests and external consumers
        expect(Object.keys(PORT_TYPE_DEFAULTS).length).toBeGreaterThan(0)
    })

    test("PORT_TYPE_SOURCE_DEFAULTS covers image, number, vectors, color, text, video", () => {
        expect(getPortTypeSourceDefault("image")?.nodeType).toBe("image")
        expect(getPortTypeSourceDefault("image")?.outputPortId).toBe("out-image")
        expect(getPortTypeSourceDefault("number")?.nodeType).toBe("number")
        expect(getPortTypeSourceDefault("number")?.outputPortId).toBe("out-value")
        expect(getPortTypeSourceDefault("vector2")?.initialParams).toEqual({ mode: "vec2" })
        expect(getPortTypeSourceDefault("vector3")?.initialParams).toEqual({ mode: "vec3" })
        expect(getPortTypeSourceDefault("vector4")?.initialParams).toEqual({ mode: "vec4" })
        expect(getPortTypeSourceDefault("color")?.nodeType).toBe("color")
        expect(getPortTypeSourceDefault("text")?.nodeType).toBe("text")
        // Video Proxy, not Video Timeline (2026-09-16): a Monitor or Exporter
        // input wants a clip.
        expect(getPortTypeSourceDefault("video")?.nodeType).toBe("videoProxy")
        expect(getPortTypeSourceDefault("video")?.outputPortId).toBe("out-video")
        // Deliberate omissions — no canonical source node.
        expect(getPortTypeSourceDefault("renderer2d")).toBeNull()
        expect(getPortTypeSourceDefault("any")).toBeNull()
        expect(Object.keys(PORT_TYPE_SOURCE_DEFAULTS).length).toBeGreaterThan(0)
    })

    test("the spawned Proxy is EMPTY: no file, same as one made from the palette", () => {
        // This is the intended behaviour. The mechanism is that the
        // source default carries no `initialParams`, so createGraphNode falls
        // through to getDefaultParams verbatim. Assert the RESULT, not the
        // mechanism: an initialParams seeded with a path would still be absent
        // from the table while being present on the node.
        const source = getPortTypeSourceDefault("video")!
        expect(source.initialParams).toBe(undefined)
        const spawned = createGraphNode({ type: source.nodeType, x: 0, y: 0 })
        const fromPalette = createGraphNode({ type: source.nodeType, x: 0, y: 0 })
        const params = spawned.params as Record<string, unknown>
        expect(params.sourcePath).toBe("")
        expect(params.sourceGuid).toBe("")
        expect(params.duration).toBe(0)
        expect(params.proxyRef).toBe("")
        // Byte-for-byte the palette node, modulo the generated id.
        expect(JSON.stringify(params)).toBe(JSON.stringify(fromPalette.params))
    })

    test("the video source default's output port exists on the node it names", () => {
        // A default that resolves to a registered type but names a port that
        // type does not have spawns a node and wires nothing.
        const source = getPortTypeSourceDefault("video")!
        const def = getNodeRegistry().get(source.nodeType)
        if (!def) throw new Error(`source default names unregistered type "${source.nodeType}"`)
        const port = def.ports.outputs.find(p => p.id === source.outputPortId)
        if (!port) {
            throw new Error(
                `"${source.nodeType}" has no output "${source.outputPortId}" - ` +
                `has: ${def.ports.outputs.map(p => p.id).join(", ")}`
            )
        }
        expect(port.type).toBe("video")
    })
})

describe("Default destination drag-out: node factory integration", () => {
    test("number node created with vec2 initialParams has the vec2 input port visible", () => {
        // Tests the createGraphNode + initialParams path the handler uses for vec2/3/4.
        const node = createGraphNode({
            type: "number",
            x: 0, y: 0,
            params: { mode: "vec2" },
        })
        // Runtime port ids are prefixed with the node id
        const vec2Input = node.inputs.find(p => p.id === `${node.id}-in-vec2`)
        expect(vec2Input).toBeTruthy()
        expect(vec2Input?.type).toBe("vector2")
        // Node was sized for vec2 mode, not scalar (via calculateNodeMinSize(type, params))
        expect((node.width ?? 0) > 0).toBe(true)
        expect((node.height ?? 0) > 0).toBe(true)
    })

    test("getPortLocalOffset returns a sensible offset for a normal node's input port", () => {
        const node = createGraphNode({ type: "blur", x: 0, y: 0 })
        const portId = `${node.id}-in-image`
        const offset = getPortLocalOffset(node, portId, false)
        expect(offset).toBeTruthy()
        if (!offset) return
        // Input ports sit on the left edge (x=0) and below the header (y>0)
        expect(offset.x).toBe(0)
        expect(offset.y).toBeGreaterThan(0)
    })

    test("getPortLocalOffset handles image node (vertically centered ports)", () => {
        const node = createGraphNode({ type: "image", x: 0, y: 0 })
        const portId = `${node.id}-in-image`
        const offset = getPortLocalOffset(node, portId, false)
        expect(offset).toBeTruthy()
        if (!offset) return
        // Image ports are pushed outside the left edge and centered vertically
        expect(offset.x).toBeLessThan(0)
        const height = node.height ?? 0
        expect(offset.y).toBeGreaterThan(0)
        expect(offset.y).toBeLessThan(height)
    })

    test("getPortLocalOffset returns null for unknown port", () => {
        const node = createGraphNode({ type: "blur", x: 0, y: 0 })
        expect(getPortLocalOffset(node, "nonexistent-port", false)).toBeNull()
    })
})

describe("Default destination drag-out: a path", () => {
    test("a Route's Path output dragged onto empty board makes a Path node, wired into its Path input", () => {
        const graph = makeSourceGraph({ type: "route", outputId: "out-path", outputType: "path" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-path", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite?.node.type).toBe("path")
        expect(composite?.connection.fromPortId).toBe("out-path")
        expect(composite?.connection.toPortId).toBe(`${composite?.node.id}-in-path`)
        expect(elementExists("omni-menu")).toBe(false)
        expectElement(`node-${composite?.node.id}`).toBeVisible()
    })
})

describe("Default destination drag-out: multi-modal number node (vector types)", () => {
    test("vector2 output creates number node pre-configured to vec2 mode", () => {
        const graph = makeSourceGraph({ type: "time", outputId: "out-vec", outputType: "vector2" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-vec", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        const params = composite.node.params as { mode?: string } | undefined
        expect(params?.mode).toBe("vec2")
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-vec2`)
    })

    test("vector3 output creates number node pre-configured to vec3 mode", () => {
        const graph = makeSourceGraph({ type: "time", outputId: "out-vec", outputType: "vector3" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-vec", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        const params = composite.node.params as { mode?: string } | undefined
        expect(params?.mode).toBe("vec3")
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-vec3`)
    })

    test("vector4 output creates number node pre-configured to vec4 mode", () => {
        const graph = makeSourceGraph({ type: "time", outputId: "out-vec", outputType: "vector4" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-vec", 700, 450)).toBe(true)
        releaseDrag(700, 450)

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return
        expect(composite.node.type).toBe("number")
        const params = composite.node.params as { mode?: string } | undefined
        expect(params?.mode).toBe("vec4")
        expect(composite.connection.toPortId).toBe(`${composite.node.id}-in-vec4`)
    })
})

describe("Default destination drag-out: created node renders", () => {
    test("newly created image node is visible in the graph view after drag-out", () => {
        const graph = makeSourceGraph({ type: "solidColor", outputId: "out-image", outputType: "image" })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={graph} onAction={a => actions.push(a)} />)
        magerie.flushLayout()

        expect(dragPortTo("source", "out-image", 700, 450)).toBe(true)
        releaseDrag(700, 450)
        magerie.flushLayout()

        const composite = findCompositeAction(actions)
        expect(composite).toBeTruthy()
        if (!composite) return

        // Verify the visual outcome, not just action payload.
        // The new node should actually render in the graph view.
        expectElement(`node-${composite.node.id}`).toBeVisible()
        // The connection to the new node should also render.
        expect(elementExists(`connection-${composite.connection.id}`)).toBe(true)
    })
})

// Harness that drives useGraphActions directly so we can verify the composite
// action's reducer + history behavior in isolation, without the full App shell.
function CompositeActionUndoHarness() {
    const initialGraph: Graph = {
        nodes: [{
            id: "source",
            type: "solidColor",
            x: 0, y: 0,
            label: "Source",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
        }],
        connections: [],
    }
    const { graph, handleAction, undo, redo, actionLog } = useGraphActions(initialGraph)
    const { undoCount } = useUndoState(actionLog)

    const newNode: GraphNode = {
        id: "image-new",
        type: "image",
        x: 300, y: 0,
        label: "Image",
        inputs: [{ id: "image-new-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "image-new-out-image", name: "Image", type: "image" }],
    }
    const newConnection: ConnectionData = {
        id: "conn-composite",
        fromNodeId: "source",
        fromPortId: "out-image",
        toNodeId: "image-new",
        toPortId: "image-new-in-image",
    }

    return (
        <View testID="composite-harness">
            <Text testID="node-count">{graph.nodes.length.toString()}</Text>
            <Text testID="conn-count">{graph.connections.length.toString()}</Text>
            <Text testID="undo-count">{undoCount.toString()}</Text>
            <Text testID="has-new-node">{graph.nodes.some(n => n.id === "image-new") ? "yes" : "no"}</Text>
            <Text testID="has-new-conn">{graph.connections.some(c => c.id === "conn-composite") ? "yes" : "no"}</Text>
            <View
                testID="dispatch-composite-btn"
                style={{ width: 50, height: 20 }}
                onPointerDown={() => handleAction({
                    type: "addNodeWithConnection",
                    node: newNode,
                    connection: newConnection,
                })}
            />
            <View
                testID="undo-btn"
                style={{ width: 50, height: 20 }}
                onPointerDown={() => undo()}
            />
            <View
                testID="redo-btn"
                style={{ width: 50, height: 20 }}
                onPointerDown={() => redo()}
            />
        </View>
    )
}

describe("Default destination drag-out: composite action undo behavior", () => {
    test("addNodeWithConnection is marked as undoable", () => {
        const action: NodeGraphAction = {
            type: "addNodeWithConnection",
            node: { id: "n1", type: "image", x: 0, y: 0, label: "Image", inputs: [], outputs: [] },
            connection: { id: "c1", fromNodeId: "a", fromPortId: "out", toNodeId: "n1", toPortId: "in" },
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("dispatching adds both node and connection in one undo step", () => {
        mountTestHarness(<CompositeActionUndoHarness />)
        magerie.flushLayout()

        expect(getText("node-count")).toBe("1")    // just source
        expect(getText("conn-count")).toBe("0")
        expect(getText("undo-count")).toBe("0")

        click("dispatch-composite-btn")

        // Both changes applied as ONE history entry.
        expect(getText("node-count")).toBe("2")
        expect(getText("conn-count")).toBe("1")
        expect(getText("undo-count")).toBe("1")
        expect(getText("has-new-node")).toBe("yes")
        expect(getText("has-new-conn")).toBe("yes")
    })

    test("undo reverts both node and connection in one step", () => {
        mountTestHarness(<CompositeActionUndoHarness />)
        magerie.flushLayout()

        click("dispatch-composite-btn")
        expect(getText("node-count")).toBe("2")

        click("undo-btn")

        // One undo = both gone.
        expect(getText("node-count")).toBe("1")
        expect(getText("conn-count")).toBe("0")
        expect(getText("has-new-node")).toBe("no")
        expect(getText("has-new-conn")).toBe("no")
    })

    test("redo restores both node and connection", () => {
        mountTestHarness(<CompositeActionUndoHarness />)
        magerie.flushLayout()

        click("dispatch-composite-btn")
        click("undo-btn")
        expect(getText("node-count")).toBe("1")

        click("redo-btn")

        expect(getText("node-count")).toBe("2")
        expect(getText("conn-count")).toBe("1")
        expect(getText("has-new-node")).toBe("yes")
        expect(getText("has-new-conn")).toBe("yes")
    })
})

// A Mesh output dragged out made a Mesh node, but dragging the second output
// out produced nothing. A body part's Skeleton output had no default
// destination, so its drag cancelled silently. Every port type a node in the
// catalog has, output or input, must make a node wired by a port that fits; a
// type with no obvious node (CHOOSE) opens the Omni menu on the nodes that
// fit, as Alt+release. No drag onto empty board cancels silently.
describe("Default destination drag-out: every port type makes a node or offers the nodes that fit", () => {
    /** No one node is the obvious one, so the menu offers them: `any` fits
     *  everything; a renderer2d input has two equal sources (plot,
     *  javascript); no node makes a path yet. */
    // A Skeleton input (the Skeleton node's) has no one source: the Skeleton
    // node and every body part make one, so the menu lists them all.
    const CHOOSE = { outputs: new Set(["any"]), inputs: new Set(["any", "renderer2d", "path", "skeleton"]) }

    // An Effect dropped on empty board makes a Scene, whose card makes a
    // native scene; the next mount drops the node without removing it, so
    // the scene is released here or it outlives the file.
    afterEach(() => releaseAllScenes())

    /** Each port type in the catalog on one side, with one node and port that has it. */
    function typesInCatalog(side: "outputs" | "inputs"): Map<string, string> {
        const types = new Map<string, string>()
        for (const def of getNodeRegistry().getAll()) {
            if (def.internal || def.placeholder) continue
            const node = createGraphNode({ type: def.type, x: 0, y: 0 })
            for (const p of node[side]) {
                if (!types.has(p.type)) types.set(p.type, `${def.type}.${p.id.slice(node.id.length + 1)}`)
            }
        }
        return types
    }

    /** The catalog's node types with an output of exactly `type`. */
    function makersOf(type: string): string[] {
        return getNodeRegistry().getAll()
            .filter(def => !def.internal && !def.placeholder && createGraphNode({ type: def.type, x: 0, y: 0 }).outputs.some(p => p.type === type))
            .map(def => def.type)
    }

    /** What letting go of `port` (on node `nodeId`) on empty board did, or why it failed. */
    function dropOnBoard(type: string, example: string, graph: Graph, nodeId: string, port: string, isOutput: boolean): string | null {
        const portType = type as GraphNode["outputs"][number]["type"]
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => actions.push(a)} />)
        magerie.flushLayout()
        if (elementExists("omni-menu")) return `${type}: the menu was open before the drag`
        if (!dragPortTo(nodeId, port, 700, 450)) return `${type}: no port to drag`
        releaseDrag(700, 450)
        const composite = findCompositeAction(actions)
        if (CHOOSE[isOutput ? "outputs" : "inputs"].has(type)) {
            if (composite) return `${type}: made ${composite.node.type}, wanted the menu`
            if (!elementExists("omni-menu")) return `${type} (${example}): nothing made and no menu`
            // The menu lists every node that makes exactly this type: once a
            // node outputs a path (Route), the Path input lists it.
            // A maker in a family (the body parts) is listed by its family's row.
            const listed = (t: string) => elementExists(`omni-item-${t}`) || elementExists(`omni-family-${getNodeRegistry().get(t)?.family}`)
            const missing = isOutput ? [] : makersOf(type).filter(t => !listed(t))
            return missing.length ? `${type}: the menu leaves out ${missing.join(", ")}` : null
        }
        if (!composite) return `${type} (${example}): nothing made${elementExists("omni-menu") ? " (menu)" : ""}`
        if (isOutput) {
            const into = composite.node.inputs.find(p => p.id === composite.connection.toPortId)
            return into && portTakesType(portType, into.type, portTakerOf(wireRules, composite.node.type)) ? null
                : `${type}: ${composite.node.type}.${composite.connection.toPortId} does not take it`
        }
        const from = composite.node.outputs.find(p => p.id === composite.connection.fromPortId)
        return from && composite.connection.toPortId === port && portTakesType(from.type, portType, portTakerOf(wireRules, "blur")) ? null
            : `${type}: ${composite.node.type}.${composite.connection.fromPortId} does not feed it`
    }

    test("the catalog has the port types this sweep is about", () => {
        const outs = typesInCatalog("outputs"), ins = typesInCatalog("inputs")
        for (const t of ["image", "mesh", "skeleton", "material", "effect"]) expect(`out ${t} ${outs.has(t)}`).toBe(`out ${t} true`)
        for (const t of ["image", "mesh", "material", "imageArray", "renderer2d", "path"]) expect(`in ${t} ${ins.has(t)}`).toBe(`in ${t} true`)
        // Liveness for the menu's list: renderer2d's makers are listed by the input sweep.
        expect(makersOf("renderer2d").length).toBeGreaterThan(0)
    })

    test("dragging out each output type onto empty board makes a node wired by a port that takes it, or offers the nodes that do", () => {
        const failed: string[] = []
        // A Subgraph's slots make an `any` output; none has one at its defaults.
        for (const [type, example] of new Map([...typesInCatalog("outputs"), ["any", "subgraph.out-any"]])) {
            const graph = makeSourceGraph({ type: "solidColor", outputId: `out-${type}`, outputType: type as GraphNode["outputs"][number]["type"] })
            const why = dropOnBoard(type, example, graph, "source", `out-${type}`, true)
            if (why) failed.push(why)
        }
        expect(failed.join("; ")).toBe("")
    })

    test("dragging each empty input type onto empty board makes a node wired by a port that feeds it, or offers the nodes that do", () => {
        const failed: string[] = []
        for (const [type, example] of typesInCatalog("inputs")) {
            const graph = makeSinkGraph({ type: "blur", inputId: `in-${type}`, inputType: type as GraphNode["inputs"][number]["type"] })
            const why = dropOnBoard(type, example, graph, "sink", `in-${type}`, false)
            if (why) failed.push(why)
        }
        expect(failed.join("; ")).toBe("")
    })
})

describe("a Skeleton output dragged onto empty board", () => {
    beforeEach(registerRigSource)
    afterEach(unregisterRigSource)

    // As a Mesh output makes a Mesh node, a Skeleton output
    // makes a Skeleton node fed by the wire (its rig to look at and edit).
    test("a Skeleton output dragged onto empty board makes a Skeleton node, wired into its Skeleton input", () => {
        const rig = createGraphNode({ type: RIG_SOURCE, x: 100, y: 100 })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={{ nodes: [rig], connections: [] }} onAction={a => actions.push(a)} />)
        magerie.flushLayout()
        const port = `${rig.id}-out-skeleton`
        expect(dragPortTo(rig.id, port, 900, 600)).toBe(true)
        releaseDrag(900, 600)
        const composite = findCompositeAction(actions)
        expect(composite?.node.type).toBe("skeleton")
        expect(composite?.connection.fromPortId).toBe(port)
        expect(composite?.connection.toPortId).toBe(`${composite?.node.id}-in-skeleton`)
        expectElement(`node-${composite?.node.id}`).toBeVisible()
    })

    // The node a drag-out makes is the selected one, as an Omni menu add's
    // is: its keys work on it, and a Skeleton or Mesh node (whose name pill
    // shows only when it is the one selected) shows its name. It came in
    // unselected and nameless.
    test("the node a drag-out makes is the one selected, its name pill showing", () => {
        const rig = createGraphNode({ type: RIG_SOURCE, x: 100, y: 100 })
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraph initialGraph={{ nodes: [rig], connections: [] }} onAction={a => actions.push(a)} />)
        magerie.flushLayout()
        expect(dragPortTo(rig.id, `${rig.id}-out-skeleton`, 900, 600)).toBe(true)
        releaseDrag(900, 600)
        magerie.flushLayout()
        const made = findCompositeAction(actions)?.node
        expect(made?.type).toBe("skeleton")
        expect(elementExists(`node-title-pill-${made?.id}`)).toBe(true)
        expectElement(`node-title-pill-${made?.id}`).toBeVisible()
        expectElement(`node-title-pill-${made?.id}`).toBeInsideOf("node-graph")

        // The same for a Mesh output's Mesh node.
        expect(dragPortTo(rig.id, `${rig.id}-out-mesh`, 900, 200)).toBe(true)
        releaseDrag(900, 200)
        magerie.flushLayout()
        const mesh = actions.filter(a => a.type === "addNodeWithConnection").map(a => (a as { node: GraphNode }).node).find(n => n.type === "mesh")
        expect(mesh?.type).toBe("mesh")
        expect(elementExists(`node-title-pill-${mesh?.id}`)).toBe(true)
        // Only the newest is selected: the Skeleton node's pill went with it.
        expect(elementExists(`node-title-pill-${made?.id}`)).toBe(false)
    })
})
