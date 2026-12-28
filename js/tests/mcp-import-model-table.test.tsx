// import_images (and so `magerie import`) puts a .glb on the board as ONE
// Scene node, its meshes and pictures inside it (a Mesh import adds an Image
// and a Material node beside it), and a table as a Spreadsheet node. The
// same read jail, position, label and beside as a picture; a file that does
// not open leaves nothing on the board. Real files, the real worker import.

import { describeIf, test, expect, beforeEach, afterEach, settle, flushAll } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { createGraphNode, type NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { peekSceneForNode, releaseAllScenes } from "../src/scene"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const READY = typeof magerie !== "undefined" && magerie.scene !== undefined && magerie.sheet !== undefined

type Item = { filePath: string; position?: { x: number; y: number }; label?: string; beside?: string }

function board(graph: Graph = { nodes: [], connections: [] }) {
    const dispatched: NodeGraphAction[] = []
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: a => dispatched.push(a),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const bring = async (images: Item[]) => {
        let res: JSONRPCResponse | null = null
        void Promise.resolve(server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "import_images", arguments: { images } } } as JSONRPCRequest))
            .then(r => { res = r as JSONRPCResponse })
        await settle("the import's answer", () => { flushAll(); return res !== null }, { budgetMs: 10000 })
        const r = res!.result as { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: { imported: number; results: Array<{ nodeId: string | null }> } }
        return { isError: r.isError === true, text: r.content.map(c => c.text ?? "").join("\n"), facts: r.structuredContent }
    }
    const added = () => dispatched.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node as GraphNode)
    return { bring, added }
}

describeIf(READY, "import_images: a model as one Scene node, a table as a Spreadsheet", () => {
    let dir = ""
    const file = (name: string, content: string | ArrayBuffer | Uint8Array) => {
        const path = magerie.fs.join(dir, name)
        const wrote = typeof content === "string" ? magerie.fs.writeFile(path, content) : magerie.fs.writeFileBuffer(path, content as ArrayBuffer)
        if (!wrote.ok) throw new Error(wrote.error.message)
        return path
    }

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `mcp-import-model-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
    })

    afterEach(() => {
        releaseAllScenes()
        releaseAllSheets()
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    test("two models: one Scene node each, where and as asked, holding the file's objects", async () => {
        const glb = file("grove.glb", madeTileGlb({ pictureSize: 16 }).bytes)
        const { bring, added } = board()
        const out = await bring([{ filePath: glb, position: { x: 40, y: -20 }, label: "Post 1" }, { filePath: glb, position: { x: 440, y: -20 } }])
        expect(out.isError, out.text).toBe(false)
        expect(added().map(n => [n.type, n.label, n.x, n.y]), "and no picture or material nodes").toEqual([["scene", "Post 1", 40, -20], ["scene", "grove", 440, -20]])
        expect(out.facts!.results.map(r => r.nodeId)).toEqual(added().map(n => n.id))
        for (const n of added()) {
            const scene = peekSceneForNode(n.id)
            expect(scene === undefined ? 0 : magerie.scene!.info(scene)!.objects).toBeGreaterThan(50)
        }
    })

    test("a file that is no model leaves nothing on the board and says so", async () => {
        const { bring, added } = board()
        const out = await bring([{ filePath: file("broken.glb", "not a model") }])
        expect(out.isError).toBe(true)
        expect(out.text).toContain("broken.glb")
        expect(added()).toEqual([])
    })

    test("a table lands as a Spreadsheet node beside the node named, its cells in it", async () => {
        const grove = createGraphNode({ type: "scene", x: 100, y: 60, id: "grove", label: "Grove" })
        const { bring, added } = board({ nodes: [grove], connections: [] })
        const out = await bring([{ filePath: file("picks.csv", "Piece,Pick\nPost,2\n"), beside: "Grove" }])
        expect(out.isError, out.text).toBe(false)
        const [node] = added()
        expect([node.type, node.label, node.y]).toEqual(["spreadsheet", "picks", 60])
        expect(node.x).toBeGreaterThan(grove.x + (grove.width ?? 0))
        expect((magerie.sheet!.sheetCsv(peekSheetForNode(node.id)!, 0) ?? "").trim()).toBe("Piece,Pick\nPost,2")
    })
})
