// #1342: an agent reads the exit code as the answer. `magerie import` exits
// 22 on an isError result and 0 otherwise (both launchers), so a file left
// out must make the result an error, saying which and why, and naming the
// nodes that did land. Real document, real PNG on disk, real embed, as in
// mcp-import-embeds (which binds a test port, so it cannot run in the lane).

import { describe, test, expect, skip, missing } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import type { NodeGraphAction } from "../src/node-graph"
import { createDocument, embedFileToHandle } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { GraphNode } from "../src/graph-model"

const DIR = () => magerie.fs.join(magerie.fs.tempDir, "mcp-import-refusals")

function writePng(tag: string): string | null {
    magerie.fs.mkdir(DIR(), true)
    const path = magerie.fs.join(DIR(), `${tag}-${Date.now()}.png`)
    const gpu = magerie.gpu
    if (!gpu) return null
    const tex = gpu.createTextureFromRGBA(new Uint8Array(8 * 8 * 4).fill(200), 8, 8)
    const ok = gpu.exportTexture(tex, path, "png", 100)
    gpu.releaseTexture(tex)
    return ok ? path : null
}

function makeDoc(tag: string): DocumentHandle {
    magerie.fs.mkdir(DIR(), true)
    const created = createDocument(magerie.fs.join(DIR(), `${tag}-${Date.now()}.mage`), tag)
    if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
    return created.value
}

function refsFor(handle: DocumentHandle | null, dispatched: NodeGraphAction[]): MCPAppRefs {
    return {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => dispatched.push(a),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        ...(handle ? {
            embedFile: (path: string) => embedFileToHandle(handle, path),
            readAsset: (ref: string) => handle.readAsset(ref),
        } : {}),
    }
}

function importAll(refs: MCPAppRefs, filePaths: string[]) {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "import_images", arguments: { images: filePaths.map(filePath => ({ filePath })) } },
    } as JSONRPCRequest) as JSONRPCResponse
    const r = res.result as { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: { imported: number; total: number } }
    return { isError: r.isError === true, text: r.content.map(c => c.text ?? "").join("\n"), facts: r.structuredContent }
}

const addedNode = (d: NodeGraphAction[]) => (d.find(a => a.type === "addNode") as { node: GraphNode } | undefined)?.node
const hiddenPng = () => magerie.fs.join(DIR(), ".hidden", "h.png")

describe("import_images: a file left out is an error (#1342)", () => {
    test("nothing imported: an error naming each file and why", () => {
        // A real document: production always wires the embed, which reads the file.
        const doc = makeDoc("none")
        try {
            const dispatched: NodeGraphAction[] = []
            const out = importAll(refsFor(doc, dispatched), [hiddenPng(), magerie.fs.join(DIR(), "not-there.png")])
            expect(out.isError).toBe(true)
            expect(out.text).toContain("Imported none of 2")
            expect(out.text).toContain("Hidden folders and files are not accessible")
            expect(out.text).toContain("not-there.png")
            expect(dispatched.filter(a => a.type === "addNode")).toHaveLength(0)
        } finally { doc.close() }
    })

    test("some imported: still an error, and it names the node that landed", () => {
        const path = writePng("partial"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("partial")
        try {
            const dispatched: NodeGraphAction[] = []
            const out = importAll(refsFor(doc, dispatched), [path, hiddenPng()])
            expect(out.isError).toBe(true)
            const node = addedNode(dispatched)
            expect(node !== undefined).toBe(true)
            expect(out.text).toContain("Imported 1 of 2")
            expect(out.text).toContain(node!.id)
            expect(out.facts?.imported).toBe(1)
        } finally { doc.close() }
    })

    test("all imported: no error", () => {
        const path = writePng("all"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("all")
        try {
            const out = importAll(refsFor(doc, []), [path])
            expect(out.isError).toBe(false)
            expect(out.facts?.imported).toBe(1)
        } finally { doc.close() }
    })
})
