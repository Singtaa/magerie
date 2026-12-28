// `magerie library` (the library tool, mcp/libraryTool.ts): what the brush
// picker and the Library offer, as the app has loaded them. Pinned: the open
// board's exported assets under In Document with its file; the Magerie
// Library's brushes, which the picker shows; a User Library file's brush,
// which only the Library shows; an asset node left unexported; and a file
// dropped in the User Library folder after the app read it.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { createDocument, hasArchive } from "../src/document"
import type { AnyDocumentNode, DocumentGraph } from "../src/document"
import { getMalSingleton } from "../src/mal"
import { resetUserLibrarySingletons, setUserLibraryDirOverride } from "../src/user-library"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"

const fs = magerie.fs
let folder = ""

function asset(type: string, label: string, exported: boolean): GraphNode {
    const node = createGraphNode({ type, x: 0, y: 0, label })
    node.exported = exported
    return node
}

/** A User Library file holding these exported nodes. */
function libraryFile(name: string, nodes: GraphNode[]): string {
    const path = fs.join(folder, name)
    const made = createDocument(path, name.replace(/\.mage$/, ""))
    if (!made.ok) throw new Error(made.error.message)
    const graph: DocumentGraph = {
        nodes: nodes.map(n => ({ id: n.id, type: n.type, x: 0, y: 0, label: n.label, inputs: n.inputs, outputs: n.outputs, params: n.params ?? {}, exported: true }) as unknown as AnyDocumentNode),
        connections: [],
    }
    made.value.updateGraph(graph)
    made.value.save()
    made.value.close()
    return path
}

/** `magerie library` against a board holding `graph`, saved at `file`. */
async function library(graph: Graph, file: string | null): Promise<{ status: number; text: string; data: Record<string, unknown> }> {
    const refs: MCPAppRefs = {
        getGraph: () => graph, getDocumentName: () => "Board", getFilePath: () => file, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    const ctx = createMCPContext(refs)
    const server = createMCPServer(ctx)
    const res = await handleCliRequest(server, JSON.stringify({ op: "call", tool: "library", args: {} }), { initialized: false })
    // The CLI call initialized it.
    const data = (server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "library", arguments: {} } }) as { result: { structuredContent: Record<string, unknown> } }).result.structuredContent
    return { status: res.status, text: String(res.body), data }
}

describeIf(hasArchive(), "magerie library: what the brush picker and the Library offer", () => {
    beforeEach(() => {
        folder = fs.join(fs.tempDir, `magerie-library-tool-${Date.now()}`)
        fs.mkdir(folder, true)
        setUserLibraryDirOverride(folder)
        resetUserLibrarySingletons()
    })
    afterEach(() => {
        resetUserLibrarySingletons()
        setUserLibraryDirOverride(null)
        fs.deleteRecursive(folder)
    })

    test("each source with its file; the picker's brushes marked; an unexported node and a file not loaded named", async () => {
        const inks = libraryFile("inks.mage", [asset("brush", "Ink Wash", true)])
        const graph: Graph = { nodes: [asset("brush", "Charcoal", true), asset("brush", "Draft", false), asset("noise", "Ground", false)], connections: [] }
        // Read once, as the app does at start; a file added after it is not loaded.
        const first = await library(graph, "/Users/me/Game/board.mage")
        expect(first.status).toBe(200)
        const later = libraryFile("later.mage", [asset("brush", "Late", true)])
        const { text, data } = await library(graph, "/Users/me/Game/board.mage")
        const lines = text.split("\n")
        expect(lines.slice(0, 2)).toEqual(["In Document (/Users/me/Game/board.mage):", "  brush    Charcoal  (brush picker too)"])
        const userAt = lines.indexOf(`User Library (${fs.resolve(inks)}):`)
        expect(userAt).toBeGreaterThan(1)
        expect(lines[userAt + 1]).toBe("  brush    Ink Wash")
        expect(lines).toContain("Not exported, so neither shows them: brush \"Draft\". Each one's Export switch puts it in.")
        expect(lines[lines.length - 1]).toBe(`Not loaded yet: ${later}. Magerie reads the User Library folder when it starts.`)
        // The Magerie Library: its file, and its brushes in the picker.
        const mal = getMalSingleton()
        const sections = data.sections as Array<{ source: string; file: string; items: Array<{ kind: string; name: string; brushPicker: boolean }> }>
        const malSection = sections.find(s => s.source === "mal")
        if (mal) {
            expect(malSection?.file).toBe(fs.resolve(mal.sourcePath))
            const brushes = malSection!.items.filter(i => i.kind === "brush")
            expect(brushes.length).toBeGreaterThan(0)
            expect(brushes.every(b => b.brushPicker)).toBe(true)
            expect(lines).toContain(`Magerie Library (${fs.resolve(mal.sourcePath)}):`)
        } else {
            expect(malSection).toBeUndefined()
        }
        // An untitled board says so.
        expect((await library(graph, null)).text.split("\n")[0]).toBe("In Document (this board, not saved yet):")
    })
})
