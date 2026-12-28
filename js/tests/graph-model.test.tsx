// Graph Model Tests
// Tests pure graph operations, port utilities, validation, and type compatibility

import { describe, test, expect } from "./framework"

import {
    forEachNodeDeep,
    // Operations
    addNode,
    addNodes,
    removeNode,
    removeNodes,
    moveNode,
    moveNodes,
    resizeNode,
    updateNodeParams,
    setNodeParams,
    setNodeLabel,
    updateNode,
    addConnection,
    removeConnection,
    removeConnections,
    createEmptyGraph,
    duplicateNodes,
    findNode,
    // Validation
    arePortTypesCompatible,
    needsCoercion,
    canConnect,
    wouldCreateCycle,
    // Types
    createEmptySelection,
    isSelectionEmpty,
    getSelectionCount,
    // Ports
    toLocalPortId,
    isSamePortId,
    retargetPortId,
} from "../src/graph-model"

import type { Graph, GraphNode, Connection, PortType } from "../src/graph-model"

// Test Helpers

function makeNode(id: string, x = 0, y = 0): GraphNode {
    return {
        id,
        type: "test",
        x,
        y,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" as PortType }],
        outputs: [{ id: "out-image", name: "Image", type: "image" as PortType }],
    }
}

function makeConnection(
    id: string,
    fromNodeId: string,
    fromPortId: string,
    toNodeId: string,
    toPortId: string
): Connection {
    return { id, fromNodeId, fromPortId, toNodeId, toPortId }
}

function makeTestGraph(): Graph {
    return {
        nodes: [
            makeNode("node-1", 0, 0),
            makeNode("node-2", 200, 0),
            makeNode("node-3", 400, 0),
        ],
        connections: [
            makeConnection("conn-1", "node-1", "node-1-out-image", "node-2", "node-2-in-image"),
            makeConnection("conn-2", "node-2", "node-2-out-image", "node-3", "node-3-in-image"),
        ],
    }
}

// Node Operations

describe("Graph Model - addNode", () => {
    test("adds a node to an empty graph", () => {
        const graph = createEmptyGraph()
        const node = makeNode("node-1")
        const result = addNode(graph, node)

        expect(result.nodes).toHaveLength(1)
        expect(result.nodes[0].id).toBe("node-1")
    })

    test("preserves existing nodes", () => {
        const graph = { nodes: [makeNode("node-1")], connections: [] }
        const result = addNode(graph, makeNode("node-2"))

        expect(result.nodes).toHaveLength(2)
        expect(result.nodes[0].id).toBe("node-1")
        expect(result.nodes[1].id).toBe("node-2")
    })

    test("does not mutate original graph", () => {
        const graph = createEmptyGraph()
        addNode(graph, makeNode("node-1"))

        expect(graph.nodes).toHaveLength(0)
    })
})

describe("Graph Model - addNodes", () => {
    test("adds multiple nodes at once", () => {
        const graph = createEmptyGraph()
        const result = addNodes(graph, [makeNode("a"), makeNode("b"), makeNode("c")])

        expect(result.nodes).toHaveLength(3)
    })

    test("returns same graph when adding empty array", () => {
        const graph = createEmptyGraph()
        const result = addNodes(graph, [])

        expect(result).toBe(graph)
    })
})

describe("Graph Model - removeNodes", () => {
    test("removes nodes by ID set", () => {
        const graph = makeTestGraph()
        const result = removeNodes(graph, new Set(["node-1"]))

        expect(result.nodes).toHaveLength(2)
        expect(findNode(result, "node-1")).toBe(undefined)
    })

    test("also removes connections referencing removed nodes", () => {
        const graph = makeTestGraph()
        const result = removeNodes(graph, new Set(["node-2"]))

        // Both connections reference node-2, so both should be gone
        expect(result.connections).toHaveLength(0)
        expect(result.nodes).toHaveLength(2)
    })

    test("returns same graph when removing empty set", () => {
        const graph = makeTestGraph()
        const result = removeNodes(graph, new Set())

        expect(result).toBe(graph)
    })
})

describe("Graph Model - removeNode", () => {
    test("removes a single node", () => {
        const graph = makeTestGraph()
        const result = removeNode(graph, "node-3")

        expect(result.nodes).toHaveLength(2)
        expect(findNode(result, "node-3")).toBe(undefined)
    })

    test("removes connections to the removed node", () => {
        const graph = makeTestGraph()
        const result = removeNode(graph, "node-3")

        expect(result.connections).toHaveLength(1)
        expect(result.connections[0].id).toBe("conn-1")
    })
})

describe("Graph Model - moveNodes", () => {
    test("moves nodes by delta", () => {
        const graph = makeTestGraph()
        const result = moveNodes(graph, new Set(["node-1"]), 50, 30)

        const moved = findNode(result, "node-1")!
        expect(moved.x).toBe(50)
        expect(moved.y).toBe(30)
    })

    test("moves multiple nodes", () => {
        const graph = makeTestGraph()
        const result = moveNodes(graph, new Set(["node-1", "node-2"]), 10, 20)

        expect(findNode(result, "node-1")!.x).toBe(10)
        expect(findNode(result, "node-1")!.y).toBe(20)
        expect(findNode(result, "node-2")!.x).toBe(210)
        expect(findNode(result, "node-2")!.y).toBe(20)
    })

    test("does not move unselected nodes", () => {
        const graph = makeTestGraph()
        const result = moveNodes(graph, new Set(["node-1"]), 50, 30)

        const unmoved = findNode(result, "node-2")!
        expect(unmoved.x).toBe(200)
        expect(unmoved.y).toBe(0)
    })

    test("returns same graph for zero delta", () => {
        const graph = makeTestGraph()
        const result = moveNodes(graph, new Set(["node-1"]), 0, 0)

        expect(result).toBe(graph)
    })

    test("returns same graph for empty set", () => {
        const graph = makeTestGraph()
        const result = moveNodes(graph, new Set(), 50, 30)

        expect(result).toBe(graph)
    })
})

describe("Graph Model - moveNode", () => {
    test("moves a single node by delta", () => {
        const graph = makeTestGraph()
        const result = moveNode(graph, "node-1", 100, 50)

        expect(findNode(result, "node-1")!.x).toBe(100)
        expect(findNode(result, "node-1")!.y).toBe(50)
    })
})

describe("Graph Model - resizeNode", () => {
    test("sets node width and height", () => {
        const graph = makeTestGraph()
        const result = resizeNode(graph, "node-1", 250, 180)

        const node = findNode(result, "node-1")!
        expect(node.width).toBe(250)
        expect(node.height).toBe(180)
    })
})

describe("Graph Model - updateNodeParams", () => {
    test("merges params into existing node params", () => {
        const graph = {
            nodes: [{ ...makeNode("node-1"), params: { radius: 5, quality: "high" } }],
            connections: [],
        }
        const result = updateNodeParams(graph, "node-1", { radius: 10 })

        const node = findNode(result, "node-1")!
        expect(node.params!.radius).toBe(10)
        expect(node.params!.quality).toBe("high")
    })

    test("adds params to node without existing params", () => {
        const graph = { nodes: [makeNode("node-1")], connections: [] }
        const result = updateNodeParams(graph, "node-1", { color: "red" })

        const node = findNode(result, "node-1")!
        expect(node.params!.color).toBe("red")
    })
})

describe("Graph Model - setNodeParams", () => {
    test("replaces all params", () => {
        const graph = {
            nodes: [{ ...makeNode("node-1"), params: { radius: 5, quality: "high" } }],
            connections: [],
        }
        const result = setNodeParams(graph, "node-1", { color: "blue" })

        const node = findNode(result, "node-1")!
        expect(node.params!.color).toBe("blue")
        expect(node.params!.radius).toBe(undefined)
    })
})

describe("Graph Model - setNodeLabel", () => {
    test("updates node label", () => {
        const graph = makeTestGraph()
        const result = setNodeLabel(graph, "node-1", "My Fancy Node")

        expect(findNode(result, "node-1")!.label).toBe("My Fancy Node")
    })
})

describe("Graph Model - updateNode", () => {
    test("updates multiple node properties at once", () => {
        const graph = makeTestGraph()
        const result = updateNode(graph, "node-1", { x: 100, y: 200, label: "Renamed" })

        const node = findNode(result, "node-1")!
        expect(node.x).toBe(100)
        expect(node.y).toBe(200)
        expect(node.label).toBe("Renamed")
    })
})

// Connection Operations

describe("Graph Model - addConnection", () => {
    test("adds a connection", () => {
        const graph = createEmptyGraph()
        const conn = makeConnection("c1", "a", "a-out", "b", "b-in")
        const result = addConnection(graph, conn)

        expect(result.connections).toHaveLength(1)
        expect(result.connections[0].id).toBe("c1")
    })

    test("preserves existing connections", () => {
        const graph = makeTestGraph()
        const conn = makeConnection("conn-3", "node-1", "node-1-out-image", "node-3", "node-3-in-image")
        const result = addConnection(graph, conn)

        expect(result.connections).toHaveLength(3)
    })
})

describe("Graph Model - removeConnection", () => {
    test("removes a connection by ID", () => {
        const graph = makeTestGraph()
        const result = removeConnection(graph, "conn-1")

        expect(result.connections).toHaveLength(1)
        expect(result.connections[0].id).toBe("conn-2")
    })
})

describe("Graph Model - removeConnections", () => {
    test("removes multiple connections", () => {
        const graph = makeTestGraph()
        const result = removeConnections(graph, new Set(["conn-1", "conn-2"]))

        expect(result.connections).toHaveLength(0)
    })

    test("returns same graph for empty set", () => {
        const graph = makeTestGraph()
        const result = removeConnections(graph, new Set())

        expect(result).toBe(graph)
    })
})

// Bulk Operations

describe("Graph Model - createEmptyGraph", () => {
    test("creates graph with no nodes or connections", () => {
        const graph = createEmptyGraph()

        expect(graph.nodes).toHaveLength(0)
        expect(graph.connections).toHaveLength(0)
    })
})

describe("Graph Model - duplicateNodes", () => {
    test("duplicates selected nodes with offset", () => {
        const graph = makeTestGraph()
        let idCounter = 0
        const generateId = () => `dup-${idCounter++}`
        const dupes = duplicateNodes(graph.nodes, new Set(["node-1", "node-3"]), 20, 20, generateId)

        expect(dupes).toHaveLength(2)
        expect(dupes[0].id).toBe("dup-0")
        expect(dupes[0].x).toBe(20)
        expect(dupes[0].y).toBe(20)
        expect(dupes[1].id).toBe("dup-1")
        expect(dupes[1].x).toBe(420)
        expect(dupes[1].y).toBe(20)
    })

    test("preserves node type and label", () => {
        const graph = makeTestGraph()
        let idCounter = 0
        const dupes = duplicateNodes(graph.nodes, new Set(["node-1"]), 0, 0, () => `dup-${idCounter++}`)

        expect(dupes[0].type).toBe("test")
        expect(dupes[0].label).toBe("node-1")
    })
})

// Query Helpers

describe("Graph Model - findNode", () => {
    test("finds existing node", () => {
        const graph = makeTestGraph()
        const node = findNode(graph, "node-2")

        expect(node).toBeDefined()
        expect(node!.id).toBe("node-2")
    })

    test("returns undefined for missing node", () => {
        const graph = makeTestGraph()
        const node = findNode(graph, "nonexistent")

        expect(node).toBe(undefined)
    })
})

// Selection Types

describe("Graph Model - Selection", () => {
    test("createEmptySelection returns empty state", () => {
        const sel = createEmptySelection()

        expect(sel.nodeIds.size).toBe(0)
        expect(sel.connectionIds.size).toBe(0)
    })

    test("isSelectionEmpty returns true for empty", () => {
        const sel = createEmptySelection()
        expect(isSelectionEmpty(sel)).toBe(true)
    })

    test("isSelectionEmpty returns false when nodes selected", () => {
        const sel = createEmptySelection()
        sel.nodeIds.add("node-1")
        expect(isSelectionEmpty(sel)).toBe(false)
    })

    test("isSelectionEmpty returns false when connections selected", () => {
        const sel = createEmptySelection()
        sel.connectionIds.add("conn-1")
        expect(isSelectionEmpty(sel)).toBe(false)
    })

    test("getSelectionCount returns total count", () => {
        const sel = createEmptySelection()
        sel.nodeIds.add("node-1")
        sel.nodeIds.add("node-2")
        sel.connectionIds.add("conn-1")

        expect(getSelectionCount(sel)).toBe(3)
    })
})

// Port Type Compatibility

describe("Graph Model - arePortTypesCompatible", () => {
    test("same types are compatible", () => {
        const types: PortType[] = ["image", "number", "vector2", "vector3", "vector4", "color", "text", "video"]
        for (const t of types) {
            expect(arePortTypesCompatible(t, t)).toBe(true)
        }
    })

    test("any type connects to anything", () => {
        expect(arePortTypesCompatible("any", "image")).toBe(true)
        expect(arePortTypesCompatible("any", "number")).toBe(true)
        expect(arePortTypesCompatible("image", "any")).toBe(true)
        expect(arePortTypesCompatible("text", "any")).toBe(true)
    })

    test("number family is interconvertible", () => {
        expect(arePortTypesCompatible("number", "vector2")).toBe(true)
        expect(arePortTypesCompatible("number", "vector3")).toBe(true)
        expect(arePortTypesCompatible("number", "vector4")).toBe(true)
        expect(arePortTypesCompatible("number", "color")).toBe(true)
    })

    test("vector types are interconvertible", () => {
        expect(arePortTypesCompatible("vector2", "vector3")).toBe(true)
        expect(arePortTypesCompatible("vector3", "vector4")).toBe(true)
        expect(arePortTypesCompatible("vector4", "color")).toBe(true)
    })

    test("color and vector4 are interchangeable", () => {
        expect(arePortTypesCompatible("color", "vector4")).toBe(true)
        expect(arePortTypesCompatible("vector4", "color")).toBe(true)
    })

    test("image is not compatible with number types", () => {
        expect(arePortTypesCompatible("image", "number")).toBe(false)
        expect(arePortTypesCompatible("number", "image")).toBe(false)
    })

    test("text is not compatible with number types", () => {
        expect(arePortTypesCompatible("text", "number")).toBe(false)
        expect(arePortTypesCompatible("text", "vector2")).toBe(false)
    })

    test("image and text are incompatible", () => {
        expect(arePortTypesCompatible("image", "text")).toBe(false)
        expect(arePortTypesCompatible("text", "image")).toBe(false)
    })
})

describe("Graph Model - needsCoercion", () => {
    test("exact matches do not need coercion", () => {
        expect(needsCoercion("number", "number")).toBe(false)
        expect(needsCoercion("image", "image")).toBe(false)
    })

    test("any type does not need coercion", () => {
        expect(needsCoercion("any", "number")).toBe(false)
        expect(needsCoercion("number", "any")).toBe(false)
    })

    test("compatible different types need coercion", () => {
        expect(needsCoercion("number", "vector2")).toBe(true)
        expect(needsCoercion("color", "vector4")).toBe(true)
        expect(needsCoercion("vector3", "number")).toBe(true)
    })
})

// Connection Validation

describe("Graph Model - canConnect", () => {
    test("rejects same-node connections", () => {
        const result = canConnect(
            { nodeId: "a", portId: "out-1", isOutput: true },
            { nodeId: "a", portId: "in-1", isOutput: false },
            []
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Cannot connect to same node")
    })

    test("rejects output-to-output connections", () => {
        const result = canConnect(
            { nodeId: "a", portId: "out-1", isOutput: true },
            { nodeId: "b", portId: "out-1", isOutput: true },
            []
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Must connect output to input")
    })

    test("rejects input-to-input connections", () => {
        const result = canConnect(
            { nodeId: "a", portId: "in-1", isOutput: false },
            { nodeId: "b", portId: "in-1", isOutput: false },
            []
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Must connect output to input")
    })

    test("allows valid output-to-input connection", () => {
        const result = canConnect(
            { nodeId: "a", portId: "out-1", isOutput: true },
            { nodeId: "b", portId: "in-1", isOutput: false },
            []
        )
        expect(result.valid).toBe(true)
    })

    test("allows valid input-to-output connection (reversed direction)", () => {
        const result = canConnect(
            { nodeId: "a", portId: "in-1", isOutput: false },
            { nodeId: "b", portId: "out-1", isOutput: true },
            []
        )
        expect(result.valid).toBe(true)
    })

    test("rejects duplicate connection", () => {
        const existing: Connection[] = [
            makeConnection("c1", "a", "out-1", "b", "in-1"),
        ]
        const result = canConnect(
            { nodeId: "a", portId: "out-1", isOutput: true },
            { nodeId: "b", portId: "in-1", isOutput: false },
            existing
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Connection already exists")
    })

    test("reports auto-disconnect when input already connected", () => {
        const existing: Connection[] = [
            makeConnection("c1", "x", "out-1", "b", "in-1"),
        ]
        const result = canConnect(
            { nodeId: "a", portId: "out-1", isOutput: true },
            { nodeId: "b", portId: "in-1", isOutput: false },
            existing
        )
        expect(result.valid).toBe(true)
        expect(result.replacesConnectionId).toBe("c1")
    })

})

describe("Graph Model - wouldCreateCycle", () => {
    test("no cycle in empty graph", () => {
        expect(wouldCreateCycle("a", "b", [])).toBe(false)
    })

    test("no cycle for independent connection", () => {
        const conns: Connection[] = [
            makeConnection("c1", "a", "a-out", "b", "b-in"),
        ]
        expect(wouldCreateCycle("c", "d", conns)).toBe(false)
    })

    // Same cases as the native GraphCore::WouldCreateCycle pins
    // (graph-native-binding.test.tsx): the two must give one answer.
    test("a wire back against an edge closes a cycle", () => {
        // Existing: a -> b. Adding b -> a closes a -> b -> a.
        const conns: Connection[] = [
            makeConnection("c1", "a", "a-out", "b", "b-in"),
        ]
        expect(wouldCreateCycle("b", "a", conns)).toBe(true)
    })

    test("a wire back against an indirect path closes a cycle", () => {
        // Existing: a -> b -> c. Adding c -> a closes it; so does c -> b.
        const conns: Connection[] = [
            makeConnection("c1", "a", "a-out", "b", "b-in"),
            makeConnection("c2", "b", "b-out", "c", "c-in"),
        ]
        expect(wouldCreateCycle("c", "a", conns)).toBe(true)
        expect(wouldCreateCycle("c", "b", conns)).toBe(true)
    })

    test("a self-wire is a cycle", () => {
        expect(wouldCreateCycle("a", "a", [])).toBe(true)
    })

    test("a wire along the existing direction is not a cycle", () => {
        // Existing: a -> b -> c. a -> c skips past b; a -> b doubles an edge.
        const conns: Connection[] = [
            makeConnection("c1", "a", "a-out", "b", "b-in"),
            makeConnection("c2", "b", "b-out", "c", "c-in"),
        ]
        expect(wouldCreateCycle("a", "c", conns)).toBe(false)
        expect(wouldCreateCycle("a", "b", conns)).toBe(false)
    })

    test("unrelated nodes have no upstream relationship", () => {
        // Existing: a -> b -> c. d is unrelated.
        const conns: Connection[] = [
            makeConnection("c1", "a", "a-out", "b", "b-in"),
            makeConnection("c2", "b", "b-out", "c", "c-in"),
        ]
        expect(wouldCreateCycle("d", "c", conns)).toBe(false)
    })
})

// Port Reference Utilities

describe("Graph Model - port ids", () => {
    test("toLocalPortId strips the owner's prefix, even when the node id has hyphens", () => {
        expect(toLocalPortId("node-123", "node-123-in-image")).toBe("in-image")
        expect(toLocalPortId("my-complex-node", "my-complex-node-out-result")).toBe("out-result")
    })

    test("toLocalPortId leaves a bare id, or another node's id, as it is", () => {
        expect(toLocalPortId("node-123", "in-image")).toBe("in-image")
        expect(toLocalPortId("node-1", "node-12-in-image")).toBe("node-12-in-image")
    })

    test("isSamePortId matches the prefixed and bare forms of one port, and nothing else", () => {
        expect(isSamePortId("n-1", "n-1-in-a", "in-a")).toBe(true)
        expect(isSamePortId("n-1", "in-a", "n-1-in-a")).toBe(true)
        expect(isSamePortId("n-1", "n-1-in-a", "n-1-in-a")).toBe(true)
        expect(isSamePortId("n-1", "n-1-in-a", "in-b")).toBe(false)
        expect(isSamePortId("n-1", "n-2-in-a", "in-a")).toBe(false)
    })

    test("retargetPortId moves a port onto another node and leaves other ids alone", () => {
        expect(retargetPortId("old-1-out-image", "old-1", "new-9")).toBe("new-9-out-image")
        expect(retargetPortId("out-image", "old-1", "new-9")).toBe("out-image")
        expect(retargetPortId("other-out-image", "old-1", "new-9")).toBe("other-out-image")
    })
})

describe("forEachNodeDeep (#821)", () => {
    test("visits every node, each subgraph interior right after its node, at any depth", () => {
        const nodes = [
            { id: "a" },
            { id: "b", subgraph: { nodes: [
                { id: "b1" },
                { id: "b2", subgraph: { nodes: [{ id: "b2x" }] } },
            ] } },
            { id: "c", subgraph: { connections: [] } },
            { id: "d", subgraph: null },
        ]
        const seen: string[] = []
        forEachNodeDeep(nodes, node => { seen.push(node.id) })
        expect(seen).toEqual(["a", "b", "b1", "b2", "b2x", "c", "d"])
    })
})
