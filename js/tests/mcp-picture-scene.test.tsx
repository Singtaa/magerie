// A picture of a Scene (artist-want try D10, 24 Nov 2026). No tool, script
// or export reaches what a Scene shows yet, and the refusals said otherwise:
// "Leave view out to picture its output", then "has no output yet. Its
// pipeline runs after a change", which sends an agent to wait for an output
// a Scene never makes. The answer says plainly that a Scene cannot be
// pictured, and names what can: the Mesh nodes wired into it, by view or
// camera, a character's meshes through its Skeleton too.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

/** One server over a courtyard: a rigged Body through its Rig and a Crate in
 *  a Scene, a Barrel beside it. Method and params in, the result out. */
function rpc(): (method: string, params: Record<string, unknown>) => unknown {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "mesh", x: 0, y: 0, id: "body-1", label: "Body" }),
            createGraphNode({ type: "skeleton", x: 300, y: 0, id: "rig-1", label: "Rig" }),
            createGraphNode({ type: "mesh", x: 0, y: 300, id: "crate-1", label: "Crate" }),
            createGraphNode({ type: "mesh", x: 0, y: 600, id: "barrel-1", label: "Barrel" }),
            createGraphNode({ type: "scene", x: 600, y: 0, id: "scene-1", label: "Courtyard" }),
        ],
        connections: [
            { id: "c1", fromNodeId: "body-1", fromPortId: "out-mesh", toNodeId: "rig-1", toPortId: "in-mesh-1" },
            { id: "c2", fromNodeId: "rig-1", fromPortId: "out-skeleton", toNodeId: "scene-1", toPortId: "in-object-1" },
            { id: "c3", fromNodeId: "crate-1", fromPortId: "out-mesh", toNodeId: "scene-1", toPortId: "in-object-2" },
        ],
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, exportTexture: () => false },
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

function tool(name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
    const r = rpc()("tools/call", { name, arguments: args }) as { isError?: boolean; content: Array<{ type: string; text?: string }> }
    return { isError: r.isError === true, text: r.content.find(c => c.type === "text")?.text ?? "" }
}

/** The one answer, whichever way the agent asked. */
function expectSceneRefusal(r: { isError: boolean; text: string }): void {
    expect(r.isError).toBe(true)
    expect(r.text).toContain("\"Courtyard\" is a Scene, and a Scene cannot be pictured yet")
    // What can: its meshes by name, the Rig's Body included, by view or camera.
    expect(r.text).toContain("\"Body\", \"Crate\"")
    expect(r.text).toContain("camera { yaw, pitch, distance }")
    // Not the Barrel, which is not in it.
    expect(r.text).not.toContain("Barrel")
    // Never a reason that sends the agent to wait or to drop the view.
    expect(r.text).not.toContain("no output yet")
    expect(r.text).not.toContain("Leave view out")
    expect(r.text).not.toContain("made none")
}

describe("a sheet cell names its node as picture does (try D11 rerun, 24 Nov 2026)", () => {
    // picture and the mesh resource took "Body"; a sheet refused it as "not
    // a Mesh node". A cell's nodeId is an id or a label, by resolveNodeArg.
    test("a Mesh node by its label is a Mesh node", () => {
        const r = tool("picture_sheet", { cells: [[{ nodeId: "Barrel", view: "front" }]] })
        expect(r.text).not.toContain("is not one")
    })

    test("a name no node has is refused as one", () => {
        const r = tool("picture_sheet", { cells: [[{ nodeId: "Wagon" }]] })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("No node has the id or label \"Wagon\"")
    })
})

describe("picture of a Scene: said plainly, with what can be pictured", () => {
    test("picture with no view", () => {
        expectSceneRefusal(tool("picture", { nodeId: "Courtyard" }))
    })

    test("picture with a view", () => {
        expectSceneRefusal(tool("picture", { nodeId: "Courtyard", view: "front" }))
    })

    test("picture with a camera, by id", () => {
        expectSceneRefusal(tool("picture", { nodeId: "scene-1", view: { yaw: 90, pitch: 20 } }))
    })

    test("a sheet with a Scene cell", () => {
        expectSceneRefusal(tool("picture_sheet", { cells: [[{ nodeId: "scene-1", view: "front" }]] }))
    })

    test("a sheet with a Scene cell by its name", () => {
        expectSceneRefusal(tool("picture_sheet", { cells: [[{ nodeId: "Courtyard", view: "front" }]] }))
    })

    test("export_image of a Scene", () => {
        expectSceneRefusal(tool("export_image", { nodeId: "Courtyard", filePath: magerie.fs.join(magerie.fs.tempDir, "mcp-picture-scene", "courtyard.png") }))
    })

    test("a Mesh node is still refused for what it is: a Scene's answer is the Scene's alone", () => {
        const r = tool("picture", { nodeId: "Barrel" })
        expect(r.text).not.toContain("is a Scene")
    })
})
