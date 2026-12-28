// The Mesh node's ports stay out of the way as Image's do, so it does not
// show too many pink and purple ports. At rest only wired ports draw. Hover
// or selection brings out Mesh, Material, the output and what is wired, never
// the other Materials; those come out while a Material wire is being dragged,
// one a slot the mesh has, and move nothing. The rule is
// capabilities.repeatedInputs (node-graph/repeatedInputs.ts). A wire to a
// hidden node is not drawn, so it keeps no port on show (models whose
// Material nodes are hidden): below.

import React, { useState } from "react"
import { describe, test, expect, clickAt, elementExists, flushAll, getElement, hoverAt, pointerSequence } from "./framework"
import { mountWithProviders } from "./framework/providers"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph"
import { nodeRegistry } from "../src/nodes"
import { dragPortTo, releaseDrag, selectNode } from "./node-graph-utils"

const SLOTS = 8
const wire = (n: string, from: string, port: string) =>
    ({ id: n, fromNodeId: from, fromPortId: `${from}-out-material`, toNodeId: "m", toPortId: `m-${port}` })

/** A Mesh of eight slots with Material and Material 3 wired (or `wires`), and
 *  a Material node with nothing on its output. */
function board(wires = [wire("c1", "a", "in-material"), wire("c3", "b", "in-material-3")]): Graph {
    return {
        nodes: [
            createGraphNode({ type: "material", id: "a", x: 20, y: 20 }),
            createGraphNode({ type: "material", id: "b", x: 20, y: 280 }),
            createGraphNode({ type: "material", id: "free", x: 280, y: 20 }),
            createGraphNode({ type: "mesh", id: "m", x: 700, y: 200, params: { materialSlots: SLOTS } }),
            createGraphNode({ type: "image", id: "img", x: 1000, y: 200 }),
        ],
        connections: wires,
    }
}

let setGraph: (g: Graph) => void = () => {}
let bridge: GraphCommandBridge | null = null
function Board({ graph, onAction }: { graph: Graph; onAction: (a: NodeGraphAction) => void }) {
    const [g, set] = useState(graph)
    setGraph = set
    return <NodeGraph initialGraph={g} onAction={onAction} onBridgeReady={b => { bridge = b }} />
}
function mount(graph = board()): NodeGraphAction[] {
    const actions: NodeGraphAction[] = []
    mountWithProviders(<Board graph={graph} onAction={a => actions.push(a)} />)
    flushAll()
    return actions
}

const PORTS = [...nodeRegistry.get("mesh")!.ports.inputs, ...nodeRegistry.get("mesh")!.ports.outputs].map(p => p.id)
/** The Mesh's ports with a dot drawn / with a hit target. */
const drawn = () => PORTS.filter(p => elementExists(`port-m-m-${p}-shape-circle`))
const mounted = () => PORTS.filter(p => elementExists(`port-m-m-${p}`))
const centreY = (id: string) => { const r = getElement(id)!.getScreenRect(); return r.y + r.height / 2 }
const portY = (p: string) => centreY(`port-m-m-${p}`)
/** The pointer moved over the node's body, no button held. */
function hoverBody(id: string): void {
    const r = getElement(`node-${id}`)!.getScreenRect()
    hoverAt(r.x + r.width / 2, r.y + r.height / 2)
}
const HIDING = nodeRegistry.getAll().filter(d => d.capabilities?.autoHidePorts && d.ports.inputs.length + d.ports.outputs.length > 0).map(d => d.type)
const SHOWN = ["in-material", "in-mesh", "in-material-3", "out-mesh"]

describe("the Mesh node's ports hide by default, as Image's do", () => {
    test("at rest only the wired Materials draw; unwired, none does, as on an Image", () => {
        mount()
        expect(drawn()).toEqual(["in-material", "in-material-3"])
        mount(board([]))
        expect(elementExists("node-m")).toBe(true)
        expect(drawn()).toEqual([])
        expect(elementExists("port-img-img-in-image")).toBe(true)
        expect(elementExists("port-img-img-in-image-shape-circle")).toBe(false)
    })

    test("selected: Material, Mesh, the output and the wired one, centred on the body; no unseen dot takes a press", () => {
        mount()
        expect(selectNode("m")).toBe(true)
        expect(drawn()).toEqual(SHOWN)
        expect(mounted()).toEqual(SHOWN)
        const body = centreY("node-m")
        expect(Math.abs((portY("in-material") + portY("in-material-3")) / 2 - body)).toBeLessThan(1)
        expect(Math.abs(portY("in-mesh") - body)).toBeLessThan(1)
    })

    test("hovered: the same ports as selected, and gone again when the pointer leaves", () => {
        mount()
        hoverBody("m")
        expect(drawn()).toEqual(SHOWN)
        expect(mounted()).toEqual(SHOWN)
        hoverAt(560, 560)
        expect(drawn()).toEqual(["in-material", "in-material-3"])
    })

    test("every node that hides its ports shows the same ones hovered as selected", () => {
        for (const type of ["image", "mesh", "skeleton", "scene"]) expect(HIDING).toContain(type)
        const wrong: string[] = []
        for (const type of HIDING) {
            const node = createGraphNode({ type, id: "n", x: 300, y: 200 })
            const ports = [...node.inputs, ...node.outputs].map(p => p.id)
            const dots = () => ports.filter(p => elementExists(`port-n-${p}-shape-circle`))
            mount({ nodes: [node], connections: [] })
            hoverAt(5, 5)
            const rest = dots()
            hoverBody("n")
            const hovered = dots()
            hoverAt(5, 5)
            const left = dots()
            // Near the corner: a control in the middle would take the press.
            const r = getElement("node-n")!.getScreenRect()
            clickAt(r.x + 8, r.y + 8)
            hoverAt(5, 5)
            const selected = dots()
            if (rest.length || left.length || !selected.length || hovered.join() !== selected.join())
                wrong.push(`${type}: rest [${rest}] hovered [${hovered}] left [${left}] selected [${selected}]`)
        }
        expect(wrong).toEqual([])
    })

    test("a Material wire dragged brings out one input a slot, moves no port, and wires where it lands", () => {
        const actions = mount()
        const before = [portY("in-material"), portY("in-material-3")]
        expect(dragPortTo("free", "free-out-material", 600, 60)).toBe(true)
        const materials = ["in-material", ...Array.from({ length: SLOTS - 1 }, (_, i) => `in-material-${i + 2}`)]
        expect(drawn()).toEqual(materials)
        expect([portY("in-material"), portY("in-material-3")]).toEqual(before)
        expect(portY("in-material-2")).toBeGreaterThan(portY("in-material-3"))

        // Over the body too, where the hover may add ports but hides none.
        const body = getElement("node-m")!.getScreenRect()
        pointerSequence([{ type: "move", x: body.x + body.width / 2, y: body.y + body.height / 2 }])
        for (const p of materials) expect(drawn()).toContain(p)

        const r = getElement("port-m-m-in-material-5")!.getScreenRect()
        const [x, y] = [r.x + r.width / 2, r.y + r.height / 2]
        pointerSequence([{ type: "move", x, y }])
        releaseDrag(x, y)
        const made = actions.find(a => a.type === "addConnection") as Extract<NodeGraphAction, { type: "addConnection" }> | undefined
        expect(made?.connection.toPortId).toBe("m-in-material-5")
        // The new wire's port stays, the rest go back.
        for (const p of ["in-material", "in-material-3", "in-material-5"]) expect(drawn()).toContain(p)
        expect(mounted()).not.toContain("in-material-2")
    })

    test("a wire of another type brings out no Material", () => {
        mount(board([]))
        expect(dragPortTo("img", "img-out-image", 600, 60)).toBe(true)
        expect(mounted()).toEqual(["in-material", "in-mesh", "out-mesh"])
        expect(drawn()).toEqual([])
        releaseDrag(-100, -100)
    })

    test("a graph from the app (an undo) places the ports by its own wires in the same render", () => {
        mount()
        expect(selectNode("m")).toBe(true)
        setGraph(board([wire("c1", "a", "in-material")]))
        flushAll()
        expect(drawn()).toEqual(["in-material", "in-mesh", "out-mesh"])
        expect(Math.abs((portY("in-material") + portY("in-mesh")) / 2 - centreY("node-m"))).toBeLessThan(1)
    })

    test("every port is still the node's own: the definition and the node hold all 32 Materials", () => {
        const node = board().nodes.find(n => n.id === "m")!
        expect(node.inputs.length).toBe(33)
        expect(nodeRegistry.get("mesh")!.capabilities?.repeatedInputs?.ids.length).toBe(32)
    })
})

/** The dots drawn, in each state. */
type Look = { rest: string; hovered: string; selected: string }

/** `graph` with these nodes hidden, moved by (dx, 0). */
const hide = (graph: Graph, ids: string[], dx = 0): Graph =>
    ({ ...graph, nodes: graph.nodes.map(n => ids.includes(n.id) ? { ...n, x: n.x + dx, hidden: true } : n) })

describe("a wire to a hidden node keeps no port on show", () => {
    test("a model whose Material nodes are hidden: no port at rest, and hovered or selected as an unwired one", () => {
        mount(hide(board(), ["a", "b"]))
        expect(elementExists("node-m")).toBe(true)
        expect(elementExists("node-a")).toBe(false)
        expect(drawn()).toEqual([])
        hoverBody("m")
        expect(drawn()).toEqual(["in-material", "in-mesh", "out-mesh"])
        const body = centreY("node-m")
        expect(Math.abs((portY("in-material") + portY("in-mesh")) / 2 - body)).toBeLessThan(1)
        hoverAt(5, 5)
        expect(drawn()).toEqual([])
        expect(selectNode("m")).toBe(true)
        expect(drawn()).toEqual(["in-material", "in-mesh", "out-mesh"])
        // No unseen dot takes a press for the hidden wire's own input.
        expect(mounted()).toEqual(["in-material", "in-mesh", "out-mesh"])
    })

    test("hiding takes the ports away, moving the hidden nodes brings none back, unhiding one brings its own", () => {
        mount()
        expect(drawn()).toEqual(["in-material", "in-material-3"])
        setGraph(hide(board(), ["a", "b"]))
        flushAll()
        expect(drawn()).toEqual([])
        setGraph(hide(board(), ["a", "b"], 60))
        flushAll()
        expect(drawn()).toEqual([])
        setGraph(hide(board(), ["a"], 60))
        flushAll()
        expect(drawn()).toEqual(["in-material-3"])
    })

    test("Show Hidden Nodes draws the wires, so their ports show with them, and go again", () => {
        mount(hide(board(), ["a", "b"]))
        bridge!.toggleShowHidden!()
        flushAll()
        expect(elementExists("node-a")).toBe(true)
        expect(drawn()).toEqual(["in-material", "in-material-3"])
        bridge!.toggleShowHidden!()
        flushAll()
        expect(drawn()).toEqual([])
    })

    test("an output with one wire to a hidden node and one to a node on show stays on show", () => {
        const out = (n: string, to: string) => ({ id: n, fromNodeId: "m", fromPortId: "m-out-mesh", toNodeId: to, toPortId: `${to}-in-mesh` })
        const nodes = [
            createGraphNode({ type: "mesh", id: "m", x: 100, y: 200 }),
            createGraphNode({ type: "mesh", id: "x", x: 700, y: 20 }),
            createGraphNode({ type: "mesh", id: "y", x: 700, y: 500 }),
        ]
        const graph = { nodes, connections: [out("c1", "x"), out("c2", "y")] }
        mount(hide(graph, ["x"]))
        expect(drawn()).toEqual(["out-mesh"])
        setGraph(hide(graph, ["x", "y"]))
        flushAll()
        expect(drawn()).toEqual([])
    })

    test("a Material wire dragged still brings the hidden wire's input out, below the rest, and moves none", () => {
        mount(hide(board(), ["b"]))
        const before = portY("in-material")
        expect(dragPortTo("free", "free-out-material", 600, 60)).toBe(true)
        expect(drawn()).toContain("in-material-3")
        expect(portY("in-material")).toBe(before)
        expect(portY("in-material-3")).toBeGreaterThan(portY("in-material-2"))
        releaseDrag(-100, -100)
        expect(drawn()).toEqual(["in-material"])
    })

    // The Image beside the Mesh, and every other kind with them: one rule.
    test("every node that hides its ports: a wire to a hidden node reads as no wire, one to a node on show keeps its port", () => {
        const wrong: string[] = []
        const seen: Record<string, { shown: Look; hidden: Look }> = {}
        for (const type of HIDING) {
            const node = createGraphNode({ type, id: "n", x: 500, y: 200 })
            const far = createGraphNode({ type: "blur", id: "far", x: 20, y: 20 })
            const ports = [...node.inputs, ...node.outputs].map(p => p.id)
            const dots = () => ports.filter(p => elementExists(`port-n-${p}-shape-circle`))
            const input = node.inputs[0]?.id
            const connections = input
                ? [{ id: "w", fromNodeId: "far", fromPortId: far.outputs[0].id, toNodeId: "n", toPortId: input }]
                : [{ id: "w", fromNodeId: "n", fromPortId: node.outputs[0].id, toNodeId: "far", toPortId: far.inputs[0].id }]
            const wired = input ?? node.outputs[0].id
            const look = (graph: Graph): Look => {
                mount(graph)
                hoverAt(5, 5)
                const rest = dots()
                hoverBody("n")
                const hovered = dots()
                hoverAt(5, 5)
                const r = getElement("node-n")!.getScreenRect()
                clickAt(r.x + 8, r.y + 8)
                hoverAt(5, 5)
                return { rest: rest.join(), hovered: hovered.join(), selected: dots().join() }
            }
            const none = look({ nodes: [node], connections: [] })
            const shown = look({ nodes: [far, node], connections })
            const hidden = look(hide({ nodes: [far, node], connections }, ["far"]))
            seen[type] = { shown, hidden }
            if (shown.rest !== wired) wrong.push(`${type} wired to a node on show, at rest: [${shown.rest}], not [${wired}]`)
            if (JSON.stringify(hidden) !== JSON.stringify(none)) wrong.push(`${type} wired to a hidden node: ${JSON.stringify(hidden)}, unwired: ${JSON.stringify(none)}`)
        }
        const image = "n-in-image,n-out-image", mesh = "n-in-material,n-in-mesh,n-out-mesh"
        expect(seen.image).toEqual({ shown: { rest: "n-in-image", hovered: image, selected: image }, hidden: { rest: "", hovered: image, selected: image } })
        expect(seen.mesh).toEqual({ shown: { rest: "n-in-material", hovered: mesh, selected: mesh }, hidden: { rest: "", hovered: mesh, selected: mesh } })
        expect(wrong).toEqual([])
    })
})
