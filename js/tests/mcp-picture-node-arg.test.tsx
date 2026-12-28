// #1342: `magerie picture <node>` with a node's label. The README and help
// write <node>, and --target takes a board's name, so an agent tries a label.
// A label one node has works; a label several have, or none, is refused with
// what to give instead, not with a reason about something else ("is not a
// Mesh node", "no output yet").

import { describe, test, expect, afterEach } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { releaseAllMeshes } from "../src/mesh"

/** One server over the board below: method and params in, the result out. */
function rpc(): (method: string, params: Record<string, unknown>) => unknown {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "mesh", x: 0, y: 0, id: "crate-1", label: "Crate" }),
            createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1", label: "Fog" }),
            createGraphNode({ type: "noise", x: 400, y: 400, id: "noise-2", label: "Fog" }),
        ],
        connections: [],
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    return (method, params) => (server.handleMessage({ jsonrpc: "2.0", id: id++, method, params } as JSONRPCRequest) as JSONRPCResponse).result
}

function world(): (args: Record<string, unknown>) => { isError: boolean; text: string } {
    const call = rpc()
    return (args) => {
        const r = call("tools/call", { name: "picture", arguments: args }) as { isError?: boolean; content: Array<{ type: string; text?: string }> }
        return { isError: r.isError === true, text: r.content.find(c => c.type === "text")?.text ?? "" }
    }
}

describe("picture: a node by its label (#1342)", () => {
    afterEach(() => releaseAllMeshes())

    test("a label no node has is refused as no such node, with what to give", () => {
        const r = world()({ nodeId: "Barrel" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("No node has the id or label \"Barrel\"")
        // A name works as well as an id, so the hint asks for neither alone
        // (#1354).
        expect(r.text).toContain("lists each node with its id and name; either one works here")
        expect(r.text).not.toContain("Give a node's id")
        expect(r.text).not.toContain("no output yet")
    })

    test("the same with view: not 'is not a Mesh node'", () => {
        const r = world()({ nodeId: "Barrel", view: "front" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("No node has the id or label \"Barrel\"")
        expect(r.text).not.toContain("is not one")
    })

    test("a label two nodes have is refused with both ids", () => {
        const r = world()({ nodeId: "Fog" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("2 nodes are labelled \"Fog\"")
        expect(r.text).toContain("noise-1")
        expect(r.text).toContain("noise-2")
    })

    test("a label one node has reaches that node: a Mesh node's view is not refused as 'not one'", () => {
        const r = world()({ nodeId: "Crate", view: "front" })
        expect(r.text).not.toContain("is not one")
        expect(r.text).not.toContain("No node has the id or label")
    })

    test("an id still works as before", () => {
        const r = world()({ nodeId: "noise-1" })
        expect(r.text).not.toContain("No node has the id or label")
    })
})

// One lookup, three callers: export and the mesh resource
// (`magerie mesh <node> check`) take a node the way picture does.
function exportWorld(): (args: Record<string, unknown>) => { isError: boolean; text: string } {
    const call = rpc()
    return (args) => {
        const r = call("tools/call", { name: "export_image", arguments: args }) as { isError?: boolean; content: Array<{ type: string; text?: string }> }
        return { isError: r.isError === true, text: r.content.find(c => c.type === "text")?.text ?? "" }
    }
}

function meshRead(node: string): string {
    const r = rpc()("resources/read", { uri: `magerie://window/main/mesh/${node}?check` }) as { contents: Array<{ text: string }> }
    return r.contents[0]?.text ?? ""
}

const exportPath = () => magerie.fs.join(magerie.fs.tempDir, "mcp-picture-node-arg", "out.png")

describe("export_image: a node by its label, as picture", () => {
    afterEach(() => releaseAllMeshes())

    test("a label no node has is refused as no such node", () => {
        const r = exportWorld()({ nodeId: "Barrel", filePath: exportPath() })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("No node has the id or label \"Barrel\"")
    })

    test("a label two nodes have is refused with both ids", () => {
        const r = exportWorld()({ nodeId: "Fog", filePath: exportPath() })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("2 nodes are labelled \"Fog\"")
    })

    test("a label one node has answers as its id does", () => {
        const byLabel = exportWorld()({ nodeId: "Crate", filePath: exportPath() })
        expect(byLabel.text).not.toContain("No node has the id or label")
        expect(byLabel.text).toBe(exportWorld()({ nodeId: "crate-1", filePath: exportPath() }).text)
    })
})

describe("the mesh resource (magerie mesh <node> check): a node by its label, as picture", () => {
    afterEach(() => releaseAllMeshes())

    test("a label one node has reads that node, as its id does", () => {
        expect(meshRead("Crate")).toBe(meshRead("crate-1"))
    })

    test("a label no node has is refused as no such node", () => {
        expect(meshRead("Barrel")).toContain("No node has the id or label \\\"Barrel\\\"")
    })

    test("a label two nodes have is refused with both ids", () => {
        expect(meshRead("Fog")).toContain("2 nodes are labelled \\\"Fog\\\"")
    })
})
