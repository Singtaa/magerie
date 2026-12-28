// Native graph binding — #142 G1–G4 acceptance.
//
// Pins the end-to-end behavior of `magerie.graph.*`: handle lifecycle
// (create / get / release), node + connection storage, derived
// indices, validation, and subscriptions. Tests run against the
// actual native binding bound at startup — no mock — so a regression
// in the C++ side or the binding glue fails here loudly.
//
// The production swap (#142 G5) is a separate test surface; this
// file covers the boundary contract before NodeGraph.tsx flips over.

import { describe, test, expect } from "./framework"
import type { GraphChangeEvent, GraphHandle } from "../src/magerie"
import { PORT_TYPES, arePortTypesCompatible } from "../src/graph-model"

// Small helper to write less boilerplate when each test allocates a
// fresh graph. Each test must call `release()` itself (or the test
// runner pools live graphs across tests and assertions get noisy).
const makeGraph = (): GraphHandle => {
    const g = magerie.graph!.create()
    expect(g).not.toBeNull()
    return g!
}

// Minimal node payload used by most tests. `params` and `ports`
// default to empty containers; specific tests override the relevant
// fields.
const makeNode = (id: string, type = "Test", x = 0, y = 0) => ({
    id, type, x, y, params: {}, ports: { inputs: [], outputs: [] },
})

const makeConn = (id: string, from: string, to: string, fromPort = "out", toPort = "in") => ({
    id, fromNodeId: from, fromPortId: fromPort, toNodeId: to, toPortId: toPort,
})

describe("magerie.graph (G1) — namespace + lifecycle", () => {
    test("binding is registered on the magerie global", () => {
        expect(typeof magerie).not.toBe("undefined")
        expect(magerie.graph).toBeDefined()
    })

    test("create() returns a handle with a stable id", () => {
        const g = makeGraph()
        expect(g.id.startsWith("graph-")).toBe(true)
        g.release()
    })

    test("get() resolves the same graph by id; null after release", () => {
        const g = makeGraph()
        const id = g.id
        const same = magerie.graph!.get(id)
        expect(same).not.toBeNull()
        expect(same!.id).toBe(id)
        g.release()
        expect(magerie.graph!.get(id)).toBeNull()
    })

    test("list() includes the graph while live, excludes after release", () => {
        const g = makeGraph()
        expect(magerie.graph!.list()).toContain(g.id)
        g.release()
        expect(magerie.graph!.list()).not.toContain(g.id)
    })

    test("namespace release() invalidates the handle", () => {
        const g = makeGraph()
        const id = g.id
        magerie.graph!.release(id)
        expect(magerie.graph!.get(id)).toBeNull()
    })

    test("starts with zero nodes and zero connections", () => {
        const g = makeGraph()
        expect(g.nodeCount()).toBe(0)
        expect(g.connectionCount()).toBe(0)
        expect(g.listNodeIds()).toEqual([])
        expect(g.listConnectionIds()).toEqual([])
        g.release()
    })
})

describe("magerie.graph (G1) — node storage", () => {
    test("addNode persists a node; getNode round-trips the fields", () => {
        const g = makeGraph()
        const ok = g.addNode({
            id: "n1", type: "Image", x: 10, y: 20,
            label: "first", width: 200, height: 150, rotation: 0.5,
            params: { source: "test", weight: 0.7 },
            hidden: true, minimal: false, exported: true,
        })
        expect(ok).toBe(true)
        expect(g.hasNode("n1")).toBe(true)
        expect(g.nodeCount()).toBe(1)
        const n = g.getNode("n1")
        expect(n).not.toBeNull()
        expect(n!.id).toBe("n1")
        expect(n!.type).toBe("Image")
        expect(n!.x).toBe(10)
        expect(n!.y).toBe(20)
        expect(n!.label).toBe("first")
        expect(n!.width).toBe(200)
        expect(n!.height).toBe(150)
        expect(n!.rotation).toBe(0.5)
        // params round-trip via JSON
        const params = n!.params as { source: string; weight: number }
        expect(params.source).toBe("test")
        expect(params.weight).toBe(0.7)
        expect(n!.hidden).toBe(true)
        expect(n!.exported).toBe(true)
        g.release()
    })

    test("addNode rejects duplicate ids", () => {
        const g = makeGraph()
        expect(g.addNode(makeNode("dup"))).toBe(true)
        expect(g.addNode(makeNode("dup"))).toBe(false)
        expect(g.nodeCount()).toBe(1)
        g.release()
    })

    test("addNode rejects empty id", () => {
        const g = makeGraph()
        expect(g.addNode(makeNode("", "T"))).toBe(false)
        expect(g.nodeCount()).toBe(0)
        g.release()
    })

    test("removeNode drops the entry and cascade-removes incident connections", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        expect(g.connect(makeConn("ab", "a", "b")).success).toBe(true)
        expect(g.connect(makeConn("bc", "b", "c")).success).toBe(true)
        expect(g.connectionCount()).toBe(2)
        expect(g.removeNode("b")).toBe(true)
        expect(g.hasNode("b")).toBe(false)
        expect(g.connectionCount()).toBe(0) // both ab and bc were incident
        expect(g.connectionsFromNode("a")).toEqual([])
        expect(g.connectionsToNode("c")).toEqual([])
        g.release()
    })

    test("removeNode of missing id returns false", () => {
        const g = makeGraph()
        expect(g.removeNode("ghost")).toBe(false)
        g.release()
    })

    test("moveNode updates position, no-op when unchanged", () => {
        const g = makeGraph()
        g.addNode(makeNode("n1"))
        expect(g.moveNode("n1", 5, 6)).toBe(true)
        expect(g.getNode("n1")!.x).toBe(5)
        expect(g.getNode("n1")!.y).toBe(6)
        // Idempotent
        expect(g.moveNode("n1", 5, 6)).toBe(true)
        g.release()
    })

    test("resizeNode partial-update: omitted dims leave stored value alone (#157)", () => {
        const g = makeGraph()
        g.addNode(makeNode("n1"))
        // First call: set all three.
        expect(g.resizeNode("n1", 100, 200, 1.5)).toBe(true)
        // Second call: width only. Height + rotation must survive.
        expect(g.resizeNode("n1", 250)).toBe(true)
        const n = g.getNode("n1")!
        expect(n.width).toBe(250)
        expect(n.height).toBe(200)         // preserved
        expect(n.rotation).toBe(1.5)       // preserved
        // Third call: height only.
        expect(g.resizeNode("n1", undefined, 300)).toBe(true)
        const n2 = g.getNode("n1")!
        expect(n2.width).toBe(250)         // preserved
        expect(n2.height).toBe(300)
        expect(n2.rotation).toBe(1.5)      // preserved
        g.release()
    })

    test("resizeNode + setNodeLabel + setNodeFlags + setNodeManagedBy", () => {
        const g = makeGraph()
        g.addNode(makeNode("n1"))
        expect(g.resizeNode("n1", 100, 200, 1.5)).toBe(true)
        expect(g.getNode("n1")!.width).toBe(100)
        expect(g.getNode("n1")!.height).toBe(200)
        expect(g.getNode("n1")!.rotation).toBe(1.5)
        expect(g.setNodeLabel("n1", "renamed")).toBe(true)
        expect(g.getNode("n1")!.label).toBe("renamed")
        expect(g.setNodeFlags("n1", true, false, true)).toBe(true)
        const n = g.getNode("n1")!
        expect(n.hidden).toBe(true)
        expect(n.minimal).toBe(false)
        expect(n.exported).toBe(true)
        expect(g.setNodeManagedBy("n1", "toolX")).toBe(true)
        expect(g.getNode("n1")!.managedBy).toBe("toolX")
        g.release()
    })

    test("setNodeParams writes opaque JSON; getNode reads it back as parsed object", () => {
        const g = makeGraph()
        g.addNode(makeNode("n1"))
        const params = { nested: { a: 1, b: [true, false, null] }, name: "test" }
        expect(g.setNodeParams("n1", params)).toBe(true)
        const read = g.getNode("n1")!.params as typeof params
        expect(read.name).toBe("test")
        expect(read.nested.a).toBe(1)
        expect(read.nested.b).toEqual([true, false, null])
        g.release()
    })

    test("setNodePorts round-trips the per-instance port snapshot", () => {
        const g = makeGraph()
        g.addNode(makeNode("n1"))
        const ports = {
            inputs:  [{ id: "in1", name: "Input 1", type: "image" }],
            outputs: [{ id: "out1", name: "Output 1", type: "image" }],
        }
        expect(g.setNodePorts("n1", ports)).toBe(true)
        const read = g.getNode("n1")!.ports as typeof ports
        expect(read.inputs.length).toBe(1)
        expect(read.outputs.length).toBe(1)
        expect((read.inputs[0] as { id: string }).id).toBe("in1")
        g.release()
    })

    test("listNodeIds returns insertion order", () => {
        const g = makeGraph()
        g.addNode(makeNode("first"))
        g.addNode(makeNode("second"))
        g.addNode(makeNode("third"))
        expect(g.listNodeIds()).toEqual(["first", "second", "third"])
        g.release()
    })
})

describe("magerie.graph (G1) — connection storage", () => {
    test("connect persists; getConnection round-trips fields", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        const res = g.connect({
            id: "c1", fromNodeId: "a", fromPortId: "out", toNodeId: "b", toPortId: "in", managed: true,
        })
        expect(res.success).toBe(true)
        expect(g.connectionCount()).toBe(1)
        const c = g.getConnection("c1")!
        expect(c.id).toBe("c1")
        expect(c.fromNodeId).toBe("a")
        expect(c.fromPortId).toBe("out")
        expect(c.toNodeId).toBe("b")
        expect(c.toPortId).toBe("in")
        expect(c.managed).toBe(true)
        g.release()
    })

    test("connect rejects self-connection", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const res = g.connect(makeConn("c1", "a", "a"))
        expect(res.success).toBe(false)
        expect(res.reason).toBeDefined()
        g.release()
    })

    test("connect rejects missing endpoint", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        expect(g.connect(makeConn("c1", "a", "ghost")).success).toBe(false)
        expect(g.connect(makeConn("c1", "ghost", "a")).success).toBe(false)
        g.release()
    })

    test("input port takes one connection; second one displaces the first", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        expect(g.connect(makeConn("c1", "a", "c", "out", "in1")).success).toBe(true)
        const res = g.connect(makeConn("c2", "b", "c", "out", "in1"))
        expect(res.success).toBe(true)
        expect(res.replacedConnectionId).toBe("c1")
        expect(g.hasConnection("c1")).toBe(false)
        expect(g.hasConnection("c2")).toBe(true)
        expect(g.connectionCount()).toBe(1)
        g.release()
    })

    test("disconnect removes a connection; missing id returns false", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.connect(makeConn("c1", "a", "b"))
        expect(g.disconnect("c1")).toBe(true)
        expect(g.connectionCount()).toBe(0)
        expect(g.disconnect("c1")).toBe(false)
        g.release()
    })

    test("replaceConnection swaps atomically", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "c"))
        const res = g.replaceConnection("c1", makeConn("c2", "b", "c"))
        expect(res.success).toBe(true)
        expect(g.hasConnection("c1")).toBe(false)
        expect(g.hasConnection("c2")).toBe(true)
        g.release()
    })

    test("indexed lookups: connectionsToNode / FromNode / ToPort / FromPort", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "b", "out", "in1"))
        g.connect(makeConn("c2", "a", "c", "out", "in2"))
        g.connect(makeConn("c3", "b", "c", "out", "in1"))
        expect(g.connectionsFromNode("a").sort()).toEqual(["c1", "c2"])
        expect(g.connectionsToNode("c").sort()).toEqual(["c2", "c3"])
        expect(g.connectionsFromPort("a", "out").sort()).toEqual(["c1", "c2"])
        expect(g.connectionsToPort("c", "in1")).toEqual(["c3"])
        g.release()
    })

    test("setGraph atomic replace + snapshot round-trip", () => {
        const g = makeGraph()
        const nodes = [makeNode("a"), makeNode("b"), makeNode("c")]
        const conns = [makeConn("ab", "a", "b"), makeConn("bc", "b", "c")]
        expect(g.setGraph(nodes, conns)).toBe(true)
        expect(g.nodeCount()).toBe(3)
        expect(g.connectionCount()).toBe(2)
        // Replace with empty
        expect(g.setGraph([], [])).toBe(true)
        expect(g.nodeCount()).toBe(0)
        expect(g.connectionCount()).toBe(0)
        g.release()
    })

    test("setGraph rejects duplicate node ids without mutating state", () => {
        const g = makeGraph()
        g.addNode(makeNode("preexisting"))
        expect(g.setGraph([makeNode("dup"), makeNode("dup")], [])).toBe(false)
        // Original state preserved
        expect(g.hasNode("preexisting")).toBe(true)
        expect(g.nodeCount()).toBe(1)
        g.release()
    })

    test("setGraph rejects dangling connection endpoints without mutating state", () => {
        const g = makeGraph()
        g.addNode(makeNode("preexisting"))
        expect(g.setGraph([makeNode("a")], [makeConn("c1", "a", "missing")])).toBe(false)
        expect(g.hasNode("preexisting")).toBe(true)
        expect(g.hasNode("a")).toBe(false)
        g.release()
    })

    test("snapshotNodes / snapshotConnections return full state in insertion order", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.connect(makeConn("c1", "a", "b"))
        const nodes = g.snapshotNodes()
        expect(nodes.length).toBe(2)
        expect(nodes[0]!.id).toBe("a")
        expect(nodes[1]!.id).toBe("b")
        const conns = g.snapshotConnections()
        expect(conns.length).toBe(1)
        expect(conns[0]!.id).toBe("c1")
        g.release()
    })

    test("a snapshot after each kind of mutation reads the graph as it is now, in order (the walk resolves entries once a mutation)", () => {
        // The whole-graph walks find each entry by position in a list built
        // after a mutation. The mutations that keep the count (a SetGraph of
        // other ids, a replaced connection, params set in place) are the
        // ones a stale list would get wrong.
        const g = makeGraph()
        const ids = () => g.snapshotNodes().map((n) => n.id)
        const wires = () => g.snapshotConnections().map((c) => `${c.id}:${c.fromNodeId}>${c.toNodeId}`)
        const agrees = () => {
            expect(ids()).toEqual(g.listNodeIds())
            expect(g.snapshotConnections().map((c) => c.id)).toEqual(g.listConnectionIds())
        }
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "b"))
        g.connect(makeConn("c2", "b", "c"))
        expect(ids()).toEqual(["a", "b", "c"])
        expect(wires()).toEqual(["c1:a>b", "c2:b>c"])
        agrees()

        g.setNodeParams("b", { seed: 7 })
        expect((g.snapshotNodes()[1]!.params as { seed?: number }).seed).toBe(7)

        expect(g.replaceConnection("c1", makeConn("c3", "a", "c")).success).toBe(true)
        expect(wires()).toEqual(["c2:b>c", "c3:a>c"])
        agrees()

        expect(g.disconnect("c2")).toBe(true)
        expect(wires()).toEqual(["c3:a>c"])

        expect(g.removeNode("b")).toBe(true)
        expect(ids().sort()).toEqual(["a", "c"])
        agrees()

        // Same count, other ids: every entry the list held is gone.
        expect(g.setGraph([makeNode("x"), makeNode("y")], [makeConn("w1", "y", "x")])).toBe(true)
        expect(ids()).toEqual(["x", "y"])
        expect(wires()).toEqual(["w1:y>x"])
        expect(g.setGraph([makeNode("p", "Other"), makeNode("q", "Other")], [makeConn("w2", "p", "q")])).toBe(true)
        expect(g.snapshotNodes().map((n) => `${n.id}:${n.type}`)).toEqual(["p:Other", "q:Other"])
        expect(wires()).toEqual(["w2:p>q"])
        agrees()

        g.addNode(makeNode("r"))
        expect(ids()).toEqual(["p", "q", "r"])
        agrees()
        g.release()
    })
})

describe("magerie.graph (G2) — topology indices", () => {
    test("downstreamNodes / upstreamNodes transitive + direct", () => {
        // a → b → c → d (chain) with side branch a → e
        const g = makeGraph()
        for (const id of ["a", "b", "c", "d", "e"]) g.addNode(makeNode(id))
        g.connect(makeConn("ab", "a", "b"))
        g.connect(makeConn("bc", "b", "c"))
        g.connect(makeConn("cd", "c", "d"))
        g.connect(makeConn("ae", "a", "e"))
        // Transitive downstream of a
        const downA = g.downstreamNodes("a", true).sort()
        expect(downA).toEqual(["b", "c", "d", "e"])
        const directDownA = g.downstreamNodes("a", false).sort()
        expect(directDownA).toEqual(["b", "e"])
        // Transitive upstream of d
        const upD = g.upstreamNodes("d", true).sort()
        expect(upD).toEqual(["a", "b", "c"])
        const directUpD = g.upstreamNodes("d", false).sort()
        expect(directUpD).toEqual(["c"])
        g.release()
    })

    test("topologicalOrder returns valid topo over a DAG", () => {
        const g = makeGraph()
        for (const id of ["a", "b", "c", "d"]) g.addNode(makeNode(id))
        g.connect(makeConn("ab", "a", "b"))
        g.connect(makeConn("bd", "b", "d"))
        g.connect(makeConn("cd", "c", "d"))
        const order = g.topologicalOrder()
        expect(order.length).toBe(4)
        // a must precede b; b and c must precede d
        const idxA = order.indexOf("a"); const idxB = order.indexOf("b")
        const idxC = order.indexOf("c"); const idxD = order.indexOf("d")
        expect(idxA).toBeLessThan(idxB)
        expect(idxB).toBeLessThan(idxD)
        expect(idxC).toBeLessThan(idxD)
        g.release()
    })

    test("isTimeNode reflects registered schema", () => {
        const g = makeGraph()
        g.registerNodeType({ type: "Time", isTimeDependent: true })
        g.registerNodeType({ type: "Static", isTimeDependent: false })
        g.addNode(makeNode("t1", "Time"))
        g.addNode(makeNode("s1", "Static"))
        g.addNode(makeNode("u1", "Unknown"))
        expect(g.isTimeNode("t1")).toBe(true)
        expect(g.isTimeNode("s1")).toBe(false)
        expect(g.isTimeNode("u1")).toBe(false)  // unregistered
        g.release()
    })

    test("hasUpstreamTimeDependent walks upstream closure for time deps", () => {
        const g = makeGraph()
        g.registerNodeType({ type: "Time", isTimeDependent: true })
        g.registerNodeType({ type: "Image", isTimeDependent: false })
        g.registerNodeType({ type: "Filter", isTimeDependent: false })
        // time → filter → image (time-dependent via chain)
        g.addNode(makeNode("time", "Time"))
        g.addNode(makeNode("filter", "Filter"))
        g.addNode(makeNode("image", "Image"))
        g.connect(makeConn("tf", "time", "filter"))
        g.connect(makeConn("fi", "filter", "image"))
        expect(g.hasUpstreamTimeDependent("image")).toBe(true)
        // Standalone image — no upstream time
        g.addNode(makeNode("solo", "Image"))
        expect(g.hasUpstreamTimeDependent("solo")).toBe(false)
        g.release()
    })
})

describe("magerie.graph (G3) — validation", () => {
    test("arePortTypesCompatible: exact match", () => {
        const g = makeGraph()
        expect(g.arePortTypesCompatible("image", "image")).toBe(true)
        expect(g.arePortTypesCompatible("number", "number")).toBe(true)
        g.release()
    })

    test("arePortTypesCompatible: any is universal", () => {
        const g = makeGraph()
        expect(g.arePortTypesCompatible("any", "image")).toBe(true)
        expect(g.arePortTypesCompatible("image", "any")).toBe(true)
        expect(g.arePortTypesCompatible("any", "any")).toBe(true)
        g.release()
    })

    test("arePortTypesCompatible: numeric family is interconvertible", () => {
        const g = makeGraph()
        expect(g.arePortTypesCompatible("number", "vector3")).toBe(true)
        expect(g.arePortTypesCompatible("vector2", "vector4")).toBe(true)
        expect(g.arePortTypesCompatible("color", "vector4")).toBe(true)
        expect(g.arePortTypesCompatible("number", "color")).toBe(true)
        g.release()
    })

    test("arePortTypesCompatible: isolated families reject crosses", () => {
        const g = makeGraph()
        expect(g.arePortTypesCompatible("image", "number")).toBe(false)
        expect(g.arePortTypesCompatible("image", "text")).toBe(false)
        expect(g.arePortTypesCompatible("text", "color")).toBe(false)
        expect(g.arePortTypesCompatible("video", "image")).toBe(false)
        g.release()
    })

    // The native rule (GraphCore::ArePortTypesCompatible) is a hand mirror of
    // COMPATIBLE_TYPES. Every ordered pair of PORT_TYPES goes through both, so
    // a new type or a changed rule on one side fails here. A type native does
    // not know reads as `any` there, which this also catches.
    test("arePortTypesCompatible: JS and native agree on every pair of port types", () => {
        const g = makeGraph()
        const disagree: string[] = []
        for (const source of PORT_TYPES) {
            for (const target of PORT_TYPES) {
                const js = arePortTypesCompatible(source, target)
                const native = g.arePortTypesCompatible(source, target)
                if (js !== native) disagree.push(`${source} -> ${target}: JS ${js}, native ${native}`)
            }
        }
        g.release()
        expect(disagree).toEqual([])
    })

    test("canConnect: success with matching schema", () => {
        const g = makeGraph()
        g.registerNodeType({
            type: "ImageSrc", inputs: [], outputs: [{ id: "out", type: "image" }],
        })
        g.registerNodeType({
            type: "ImageSink", inputs: [{ id: "in", type: "image" }], outputs: [],
        })
        g.addNode(makeNode("src", "ImageSrc"))
        g.addNode(makeNode("sink", "ImageSink"))
        const r = g.canConnect("src", "out", "sink", "in")
        expect(r.ok).toBe(true)
        expect(r.needsCoercion).toBe(false)
        g.release()
    })

    test("canConnect: coercion flagged for numeric-family cross", () => {
        const g = makeGraph()
        g.registerNodeType({ type: "NumSrc", inputs: [], outputs: [{ id: "out", type: "number" }] })
        g.registerNodeType({ type: "ColorSink", inputs: [{ id: "in", type: "color" }], outputs: [] })
        g.addNode(makeNode("a", "NumSrc"))
        g.addNode(makeNode("b", "ColorSink"))
        const r = g.canConnect("a", "out", "b", "in")
        expect(r.ok).toBe(true)
        expect(r.needsCoercion).toBe(true)
        g.release()
    })

    test("canConnect: type mismatch rejected", () => {
        const g = makeGraph()
        g.registerNodeType({ type: "ImgSrc",  inputs: [], outputs: [{ id: "out", type: "image" }] })
        g.registerNodeType({ type: "TextSink", inputs: [{ id: "in", type: "text" }], outputs: [] })
        g.addNode(makeNode("a", "ImgSrc"))
        g.addNode(makeNode("b", "TextSink"))
        const r = g.canConnect("a", "out", "b", "in")
        expect(r.ok).toBe(false)
        expect(r.reason).toBeDefined()
        g.release()
    })

    test("canConnect: material is first-class native, not 'any' (#287 item 11)", () => {
        // "material" used to fall through StringToPortType to PortType::Any,
        // so production connection validation (which routes through this
        // native path) accepted image -> material wires that the JS-side
        // validators (test-env fallback) reject - production and tests
        // disagreed on validity, and the mismatched wire fed null into
        // pipeline coercion (silently dead input).
        const g = makeGraph()
        g.registerNodeType({ type: "ImgSrc",   inputs: [], outputs: [{ id: "out", type: "image" }] })
        g.registerNodeType({ type: "MatSrc",   inputs: [], outputs: [{ id: "out", type: "material" }] })
        g.registerNodeType({ type: "MatSink",  inputs: [{ id: "in", type: "material" }], outputs: [] })
        g.addNode(makeNode("img", "ImgSrc"))
        g.addNode(makeNode("mat", "MatSrc"))
        g.addNode(makeNode("sink", "MatSink"))

        // Cross-family wire into a material port must be rejected.
        const cross = g.canConnect("img", "out", "sink", "in")
        expect(cross.ok).toBe(false)

        // material -> material stays allowed, no coercion.
        const same = g.canConnect("mat", "out", "sink", "in")
        expect(same.ok).toBe(true)
        expect(same.needsCoercion).toBe(false)

        // And the compat surface agrees both ways.
        expect(g.arePortTypesCompatible("material", "material")).toBe(true)
        expect(g.arePortTypesCompatible("number", "material")).toBe(false)
        g.release()
    })

    test("canConnect: cycle rejected", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.connect(makeConn("ab", "a", "b"))
        const r = g.canConnect("b", "out", "a", "in")
        expect(r.ok).toBe(false)
        g.release()
    })

    test("canConnect: signals replacesConnectionId when input port already has one", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "c", "out", "in1"))
        const r = g.canConnect("b", "out", "c", "in1")
        expect(r.ok).toBe(true)
        expect(r.replacesConnectionId).toBe("c1")
        g.release()
    })

    test("wouldCreateCycle: direct + transitive", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("ab", "a", "b"))
        g.connect(makeConn("bc", "b", "c"))
        expect(g.wouldCreateCycle("c", "a")).toBe(true)  // c → a would close a→b→c→a
        expect(g.wouldCreateCycle("c", "b")).toBe(true)  // c → b would close b→c→b
        expect(g.wouldCreateCycle("a", "a")).toBe(true)  // self
        expect(g.wouldCreateCycle("a", "c")).toBe(false) // already a→…→c forward; not yet a cycle
        g.release()
    })

    test("connect itself rejects cycles eagerly", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.connect(makeConn("c1", "a", "b"))
        const r = g.connect(makeConn("c2", "b", "a"))
        expect(r.success).toBe(false)
        g.release()
    })
})

describe("magerie.graph (G4) — subscriptions", () => {
    const collect = (g: GraphHandle) => {
        const events: GraphChangeEvent[] = []
        g.onChange((ev) => { events.push(ev) })
        return events
    }

    test("onChange fires nodeAdded / nodeRemoved", () => {
        const g = makeGraph()
        const events = collect(g)
        g.addNode(makeNode("a"))
        expect(events.length).toBe(1)
        expect(events[0]!.kind).toBe("nodeAdded")
        if (events[0]!.kind === "nodeAdded") expect(events[0]!.nodeId).toBe("a")
        g.removeNode("a")
        expect(events.length).toBe(2)
        expect(events[1]!.kind).toBe("nodeRemoved")
        g.release()
    })

    test("onChange fires nodeMoved / nodeResized / nodeLabelChanged / nodeParamsChanged / nodeFlagsChanged", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const events = collect(g)
        g.moveNode("a", 1, 2)
        g.resizeNode("a", 10, 20)
        g.setNodeLabel("a", "L")
        g.setNodeParams("a", { x: 1 })
        g.setNodeFlags("a", true, false, false)
        const kinds = events.map((e) => e.kind)
        expect(kinds).toEqual(["nodeMoved", "nodeResized", "nodeLabelChanged", "nodeParamsChanged", "nodeFlagsChanged"])
        g.release()
    })

    test("onChange fires connectionAdded / connectionRemoved with from/to ids", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        const events = collect(g)
        g.connect(makeConn("c1", "a", "b"))
        expect(events.length).toBe(1)
        const e0 = events[0]!
        expect(e0.kind).toBe("connectionAdded")
        if (e0.kind === "connectionAdded") {
            expect(e0.connectionId).toBe("c1")
            expect(e0.fromNodeId).toBe("a")
            expect(e0.toNodeId).toBe("b")
        }
        g.disconnect("c1")
        expect(events.length).toBe(2)
        expect(events[1]!.kind).toBe("connectionRemoved")
        g.release()
    })

    test("removeNode emits ONE nodeRemoved (cascade-removed edges are silent)", () => {
        // Rationale: per-edge events on cascade-remove generate event
        // storms (an Image node with many filter connections would
        // dispatch N+1 events per removal); consumers can derive
        // edge removals from the post-event topology.
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "b"))
        g.connect(makeConn("c2", "b", "c"))
        const events = collect(g)
        g.removeNode("b")
        // Only one event for the node removal itself.
        expect(events.length).toBe(1)
        expect(events[0]!.kind).toBe("nodeRemoved")
        g.release()
    })

    test("setGraph emits a single bulkChange event regardless of node count", () => {
        const g = makeGraph()
        const events = collect(g)
        const nodes = Array.from({ length: 10 }, (_, i) => makeNode(`n${i}`))
        const conns = []
        for (let i = 1; i < 10; i++) conns.push(makeConn(`c${i}`, `n${i - 1}`, `n${i}`))
        g.setGraph(nodes, conns)
        expect(events.length).toBe(1)
        expect(events[0]!.kind).toBe("bulkChange")
        g.release()
    })

    test("replaceConnection emits a single connectionAdded (atomic swap)", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "c"))
        const events = collect(g)
        g.replaceConnection("c1", makeConn("c2", "b", "c"))
        // One event, not two
        expect(events.length).toBe(1)
        expect(events[0]!.kind).toBe("connectionAdded")
        g.release()
    })

    test("onChange(null) clears the callback", () => {
        const g = makeGraph()
        const events: GraphChangeEvent[] = []
        g.onChange((ev) => { events.push(ev) })
        g.addNode(makeNode("a"))
        expect(events.length).toBe(1)
        g.onChange(null)
        g.addNode(makeNode("b"))
        expect(events.length).toBe(1) // no growth
        g.release()
    })

    test("connect with displacement emits ONE connectionAdded (displaced edge is silent)", () => {
        // Matches the cascade-remove silence pattern for replaceConnection;
        // the consumer sees the new edge land and can derive the
        // displacement from `result.replacedConnectionId`.
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.addNode(makeNode("b"))
        g.addNode(makeNode("c"))
        g.connect(makeConn("c1", "a", "c", "out", "in1"))
        const events = collect(g)
        const res = g.connect(makeConn("c2", "b", "c", "out", "in1"))
        expect(res.replacedConnectionId).toBe("c1")
        expect(events.length).toBe(1)
        expect(events[0]!.kind).toBe("connectionAdded")
        g.release()
    })

    // #155: setNodeParams optional changedKeys hint propagates onto the
    // emitted nodeParamsChanged event. Consumers (e.g. NativePipelineEngine
    // post-#141 P3) use this to scope invalidation.
    test("setNodeParams without changedKeys → event has no changedKeys field", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const events = collect(g)
        g.setNodeParams("a", { x: 1, y: 2 })
        expect(events.length).toBe(1)
        const ev = events[0]!
        expect(ev.kind).toBe("nodeParamsChanged")
        if (ev.kind === "nodeParamsChanged") {
            expect(ev.changedKeys).toBe(undefined)
        }
        g.release()
    })

    test("setNodeParams with changedKeys=['x'] → event carries that hint", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const events = collect(g)
        g.setNodeParams("a", { x: 1, y: 2 }, ["x"])
        expect(events.length).toBe(1)
        const ev = events[0]!
        expect(ev.kind).toBe("nodeParamsChanged")
        if (ev.kind === "nodeParamsChanged") {
            expect(ev.changedKeys).toEqual(["x"])
        }
        g.release()
    })

    test("setNodeParams with multi-key changedKeys preserves order + duplicates", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const events = collect(g)
        g.setNodeParams("a", { x: 1, y: 2, z: 3 }, ["z", "x", "y"])
        const ev = events[0]!
        if (!(ev.kind === "nodeParamsChanged")) throw new Error("expected a nodeParamsChanged event")
        expect(ev.changedKeys).toEqual(["z", "x", "y"])
        g.release()
    })

    test("setNodeParams with empty changedKeys array → event has no changedKeys (treated as 'unknown')", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const events = collect(g)
        g.setNodeParams("a", { x: 1 }, [])
        const ev = events[0]!
        if (!(ev.kind === "nodeParamsChanged")) throw new Error("expected a nodeParamsChanged event")
        // Empty list at the source is dropped by the binding so the
        // event field is undefined — same as "no hint provided".
        expect(ev.changedKeys).toBe(undefined)
        g.release()
    })

    test("setNodeParams with no-op (params unchanged) does NOT emit event", () => {
        // The binding short-circuits when paramsJson is identical to the
        // current state; consumers don't see spurious changedKeys events.
        const g = makeGraph()
        g.addNode(makeNode("a"))
        g.setNodeParams("a", { x: 1 })  // initial set
        const events = collect(g)
        g.setNodeParams("a", { x: 1 }, ["x"])  // same value, with hint
        expect(events.length).toBe(0)
        g.release()
    })
})

describe("magerie.graph (G1) — stale handle behavior", () => {
    test("methods on a released handle no-op safely", () => {
        const g = makeGraph()
        g.release()
        // Methods should return their failure sentinels, not crash.
        expect(g.addNode(makeNode("a"))).toBe(false)
        expect(g.removeNode("a")).toBe(false)
        expect(g.getNode("a")).toBeNull()
        expect(g.nodeCount()).toBe(0)
        expect(g.listNodeIds()).toEqual([])
        expect(g.snapshotNodes()).toEqual([])
        expect(g.connectionsToNode("a")).toEqual([])
    })

    test("namespace get() then mutating works (handles are equivalent)", () => {
        const g = makeGraph()
        g.addNode(makeNode("a"))
        const id = g.id
        const same = magerie.graph!.get(id)!
        // Mutating via the resolved handle updates the same graph
        same.addNode(makeNode("b"))
        expect(g.nodeCount()).toBe(2)
        g.release()
    })
})
