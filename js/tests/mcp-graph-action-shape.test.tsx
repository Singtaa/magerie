// graph_action's agent-facing shape contract (docs/agent-access-research.md).
//
// Measured on cold Claude Code runs over MCP: all three runs' FIRST
// graph_action failed. Two sent `nodeType` for `type`; the third omitted
// `position` and got a raw `cannot read property 'x' of undefined` from deep in
// the context, because nothing checked the field before `position.x` was read.
// The same runs through the `magerie` CLI made the mistake zero times: its
// help text shows a worked example with the exact field names, while the MCP
// tool description pointed at a docs resource instead.
// Omitting position now requests automatic placement. Explicit coordinates
// still have to be finite numbers.

import { describe, test, expect } from "./framework"
import { createMCPContext, validateActionShape } from "../src/mcp/createContext"
import { createMCPServer, getAllTools } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"
import { createGraphNode } from "../src/node-graph"

function makeRefs(graph: Graph, dispatched: NodeGraphAction[]): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: a => { dispatched.push(a) },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

type Row = { index: number; action: string; success: boolean; error?: string; id?: string }

function graphAction(actions: unknown[], graph: Graph = { nodes: [], connections: [] }): { rows: Row[]; dispatched: NodeGraphAction[] } {
    const dispatched: NodeGraphAction[] = []
    const server = createMCPServer(createMCPContext(makeRefs(graph, dispatched)))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: { actions } },
    } as JSONRPCRequest) as JSONRPCResponse
    const result = res.result as { structuredContent: { results: Row[] } }
    return { rows: result.structuredContent.results, dispatched }
}

describe("MCP graph_action — addNode position", () => {
    test("a valid addNode still lands (liveness for the refusals below)", () => {
        const { rows, dispatched } = graphAction([{ action: "addNode", type: "noise", position: { x: 10, y: 20 } }])
        expect(rows[0].success).toBe(true)
        expect(dispatched.map(a => a.type)).toEqual(["addNode"])
    })

    test("addNode without position uses the row beside existing nodes when there is no live view", () => {
        const existing = createGraphNode({ type: "noise", x: 100, y: 80 })
        const { rows, dispatched } = graphAction([{ action: "addNode", type: "noise" }], { nodes: [existing], connections: [] })
        expect(rows[0].success).toBe(true)
        expect(dispatched.map(a => a.type)).toEqual(["addNode"])
        const added = dispatched.find(a => a.type === "addNode")
        expect(added?.node.x).toBeGreaterThan(existing.x + (existing.width ?? 0))
        expect(added?.node.y).toBe(0)
    })

    test("malformed explicit coordinates are refused with the shape to send", () => {
        for (const position of [{ x: 5 }, { x: "5", y: 0 }, [0, 0], null]) {
            const { rows, dispatched } = graphAction([{ action: "addNode", type: "noise", position }])
            expect(rows[0].success).toBe(false)
            const error = rows[0].error ?? ""
            expect(error.includes('"position": { "x": <number>, "y": <number> }')).toBe(true)
            expect(dispatched).toHaveLength(0)
        }
    })

    test("addNode without a type names the missing field", () => {
        const error = validateActionShape({ action: "addNode", position: { x: 0, y: 0 } }) ?? ""
        expect(error.includes('"type"')).toBe(true)
    })
})

// One moveNodes position with no x and a null y moved the node to NaN: every
// render then threw in setPath, the board never recovered and the agent
// server stopped answering (#913). Coordinates are checked at the boundary,
// as addNode's are, so a bad call is refused and never reaches the board.
describe("MCP graph_action — moveNodes and duplicateNodes coordinates (#913)", () => {
    const board = (): Graph => ({ nodes: [createGraphNode({ type: "noise", id: "a", x: 0, y: 0 })], connections: [] })

    test("a valid moveNodes still lands (liveness for the refusals below)", () => {
        const { rows, dispatched } = graphAction([{ action: "moveNodes", positions: [{ nodeId: "a", x: 10, y: 20 }] }], board())
        expect(rows[0].success).toBe(true)
        expect(dispatched.map(a => a.type)).toEqual(["moveNodes"])
    })

    test("a position without two finite numbers is refused, and nothing moves", () => {
        const bad: unknown[] = [{ nodeId: "a", y: null }, { nodeId: "a", x: 1 }, { nodeId: "a", x: "1", y: 2 }, { x: 1, y: 2 }, null]
        for (const p of bad) {
            const { rows, dispatched } = graphAction([{ action: "moveNodes", positions: [p] }], board())
            expect(`${JSON.stringify(p)} ${rows[0].success}`).toBe(`${JSON.stringify(p)} false`)
            expect((rows[0].error ?? "").includes(`"positions": [{ "nodeId": "<id>", "x": <number>, "y": <number> }]`)).toBe(true)
            expect(dispatched).toHaveLength(0)
        }
    })

    test("positions that are not a list, or an empty one, are refused", () => {
        for (const positions of [undefined, {}, [], "a"]) {
            const error = validateActionShape({ action: "moveNodes", positions }) ?? ""
            expect(error.includes("positions")).toBe(true)
        }
    })

    test("a duplicateNodes offset must be two numbers when it is given", () => {
        expect(validateActionShape({ action: "duplicateNodes", nodeIds: ["a"] })).toBe(null)
        expect(validateActionShape({ action: "duplicateNodes", nodeIds: ["a"], offset: { x: 40, y: 0 } })).toBe(null)
        for (const offset of [{ x: "40", y: 0 }, { x: 40 }, null]) {
            expect((validateActionShape({ action: "duplicateNodes", nodeIds: ["a"], offset }) ?? "").includes("offset")).toBe(true)
        }
    })
})

describe("MCP graph_action — wrong field names point at the right one", () => {
    test("nodeType on addNode suggests type", () => {
        const { rows } = graphAction([{ action: "addNode", nodeType: "noise", position: { x: 0, y: 0 } }])
        expect(rows[0].success).toBe(false)
        expect((rows[0].error ?? "").includes('did you mean "type"')).toBe(true)
    })

    test("common aliases map to the field the action actually takes", () => {
        const cases: Array<[Record<string, unknown>, string]> = [
            [{ action: "setParams", id: "n1", params: {} }, 'did you mean "nodeId"'],
            [{ action: "setParams", nodeId: "n1", parameters: {} }, 'did you mean "params"'],
            [{ action: "addConnection", from: "a", fromPort: "o", toNode: "b", toPort: "i" }, 'did you mean "fromNode"'],
            [{ action: "addConnection", fromNode: "a", fromPort: "o", target: "b", toPort: "i" }, 'did you mean "toNode"'],
            [{ action: "renameNode", nodeId: "n1", name: "x" }, 'did you mean "label"'],
        ]
        for (const [action, hint] of cases) {
            expect((validateActionShape(action) ?? "").includes(hint)).toBe(true)
        }
    })
})

describe("MCP graph_action — the description carries a worked example", () => {
    test("an addNode example with the exact field names sits near the top", () => {
        const tool = getAllTools().find(t => t.definition.name === "graph_action")
        expect(tool !== undefined).toBe(true)
        const description = tool!.definition.description ?? ""
        // Front-loaded: some clients truncate long descriptions.
        const head = description.slice(0, 700)
        expect(head.includes('{"action":"addNode","type":"noise","position":{"x":0,"y":0}}')).toBe(true)
        expect(head.includes('"fromNode":"$0"')).toBe(true)
    })
})
