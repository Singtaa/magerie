// Agent-plan item 9 (docs/agent-review.md Part 4): import_images embeds the
// file in the document, exactly like a user's drop, instead of keeping the
// outside path. A board an agent built must not break when the source file
// moves. Both doors share one builder (node-graph/imageImport.ts), so the
// same file yields the same node through either.
//
// Real document (createDocument), real PNG on disk (written through the GPU),
// real embed (embedFileToHandle): the refs are the ones useMCPServer wires.

import React from "react"
import { describe, test, expect, skip, afterEach, mountTestHarness, flushAll, fileDrop, advanceFrames, missing } from "./framework"
import { TEST_PORTS } from "./ports"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { useMCPServer } from "../src/app"
import { isMCPTransportRunning, createMCPContext, createMCPServer, stopMCPTransport } from "../src/mcp"
import { _setAgentAccessDirForTests } from "../src/mcp/testing"
import { View } from "../src/components"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import { embedAndProbeImage, createImportedImageNode } from "../src/node-graph"
import { createDocument, embedFileToHandle } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { GraphNode } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

const W = 40, H = 24

/** A real W x H PNG on disk, so the probe and the embed read real bytes. */
function writePng(tag: string): string | null {
    const dir = magerie.fs.join(magerie.fs.tempDir, "mcp-import-embeds")
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, `${tag}-${Date.now()}.png`)
    const gpu = magerie.gpu
    if (!gpu) return null
    const rgba = new Uint8Array(W * H * 4).fill(200)
    const tex = gpu.createTextureFromRGBA(rgba, W, H)
    const ok = gpu.exportTexture(tex, path, "png", 100)
    gpu.releaseTexture(tex)
    return ok ? path : null
}

function makeDoc(tag: string): DocumentHandle {
    const dir = magerie.fs.join(magerie.fs.tempDir, "mcp-import-embeds")
    magerie.fs.mkdir(dir, true)
    const created = createDocument(magerie.fs.join(dir, `${tag}-${Date.now()}.mage`), tag)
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
        // What useMCPServer wires from the live document handle.
        ...(handle ? {
            embedFile: (path: string) => embedFileToHandle(handle, path),
            readAsset: (ref: string) => handle.readAsset(ref),
        } : {}),
    }
}

function importThroughTool(refs: MCPAppRefs, filePath: string, position?: { x: number; y: number }) {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "import_images", arguments: { images: [{ filePath, ...(position ? { position } : {}) }] } },
    } as JSONRPCRequest) as JSONRPCResponse
    return (res.result as { structuredContent: { imported: number; results: Array<{ nodeId: string | null; error?: string }> } }).structuredContent
}

const addedNode = (d: NodeGraphAction[]) => (d.find(a => a.type === "addNode") as { node: GraphNode } | undefined)?.node

describe("import_images embeds the file, like a drop (item 9)", () => {
    test("the node references an embedded asset holding the file's bytes, not the outside path", () => {
        const path = writePng("embed"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("embed")
        try {
            const dispatched: NodeGraphAction[] = []
            const out = importThroughTool(refsFor(doc, dispatched), path)
            expect(out.imported).toBe(1)
            const node = addedNode(dispatched)!
            const ref = (node.params as { assetRef?: string }).assetRef!
            expect(ref.startsWith("assets/")).toBe(true)
            const src = magerie.fs.readFileBuffer(path)
            expect(src.ok).toBe(true)
            expect(doc.readAsset(ref)!.byteLength).toBe(src.ok ? src.value.byteLength : -1)
        } finally { doc.close() }
    })

    test("the board survives the source file going away", () => {
        const path = writePng("moved"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("moved")
        try {
            const dispatched: NodeGraphAction[] = []
            importThroughTool(refsFor(doc, dispatched), path)
            const ref = (addedNode(dispatched)!.params as { assetRef: string }).assetRef
            magerie.fs.delete(path)
            expect(magerie.fs.exists(path)).toBe(false)
            expect(doc.readAsset(ref) !== null).toBe(true)
        } finally { doc.close() }
    })

    test("the canvas takes the image's own size, as a drop does", () => {
        const path = writePng("dims"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("dims")
        try {
            const dispatched: NodeGraphAction[] = []
            importThroughTool(refsFor(doc, dispatched), path, { x: 100, y: 50 })
            const node = addedNode(dispatched)!
            const p = node.params as { canvasWidth?: number; canvasHeight?: number }
            expect(p.canvasWidth).toBe(W)
            expect(p.canvasHeight).toBe(H)
            // The agent's position is the node's top-left, as it always was.
            expect(node.x).toBe(100)
            expect(node.y).toBe(50)
        } finally { doc.close() }
    })

    test("same file, same node: the tool and the drop share one builder", () => {
        const path = writePng("same"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("same")
        try {
            const dispatched: NodeGraphAction[] = []
            importThroughTool(refsFor(doc, dispatched), path, { x: 0, y: 0 })
            const viaTool = addedNode(dispatched)!
            const docAccess = { embedFile: (p: string) => embedFileToHandle(doc, p), readAsset: (r: string) => doc.readAsset(r) }
            const { assetRef, dims } = embedAndProbeImage(path, docAccess)
            const viaDrop = createImportedImageNode(assetRef, dims, 0, 0)
            expect([viaTool.width, viaTool.height]).toEqual([viaDrop.width, viaDrop.height])
            const pt = viaTool.params as Record<string, unknown>, pd = viaDrop.params as Record<string, unknown>
            expect([pt.canvasWidth, pt.canvasHeight]).toEqual([pd.canvasWidth, pd.canvasHeight])
            expect(String(pt.assetRef).startsWith("assets/") && String(pd.assetRef).startsWith("assets/")).toBe(true)
        } finally { doc.close() }
    })

    test("with no document to embed into, the node keeps the path (the drop's fallback)", () => {
        const path = writePng("nodoc"); if (!path) return skip(missing("gpu-png-export"))
        const dispatched: NodeGraphAction[] = []
        const out = importThroughTool(refsFor(null, dispatched), path)
        expect(out.imported).toBe(1)
        expect((addedNode(dispatched)!.params as { assetRef: string }).assetRef).toBe(path)
    })

    test("the path jail still runs first: a refused path embeds nothing", () => {
        const doc = makeDoc("jail")
        try {
            const dispatched: NodeGraphAction[] = []
            const out = importThroughTool(refsFor(doc, dispatched), "/etc/shadow.png")
            expect(out.imported).toBe(0)
            expect(out.results[0].error !== undefined).toBe(true)
            expect(dispatched.length).toBe(0)
        } finally { doc.close() }
    })
})

// place:"view", what `magerie import` sends (docs/design/driving-magerie.md):
// where the person is looking, clear of the nodes there, selected, and the
// view moved only when the picture is not all on screen.

interface FakeBridge { selected: string[][]; framed: unknown[]; viewport: { x: number; y: number; scale: number; width: number; height: number } }

async function placedImport(viewport: FakeBridge["viewport"], occupied: GraphNode[], extra: Record<string, unknown> = {}) {
    const path = writePng("place")
    if (!path) return null
    const bridge: FakeBridge = { selected: [], framed: [], viewport }
    const dispatched: NodeGraphAction[] = []
    const refs: MCPAppRefs = {
        ...refsFor(null, dispatched),
        getGraph: () => ({ nodes: occupied, connections: [] }),
        getBridge: () => ({
            getViewport: () => bridge.viewport,
            setSelection: (ids: string[]) => { bridge.selected.push(ids) },
            frameBounds: (b: unknown) => { bridge.framed.push(b) },
        }) as never,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "import_images", arguments: { images: [{ filePath: path, place: "view", ...extra }] } },
    } as JSONRPCRequest)
    // The selection and the framing land two frames on, once the board has
    // rendered the node.
    const selectedAtOnce = bridge.selected.length
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    for (let i = 0; i < 4; i++) await frame()
    return { node: addedNode(dispatched)!, bridge, selectedAtOnce }
}

const overlaps = (a: GraphNode, b: GraphNode) =>
    a.x < b.x + (b.width ?? 0) && b.x < a.x + (a.width ?? 0) && a.y < b.y + (b.height ?? 0) && b.y < a.y + (a.height ?? 0)

describe("import_images place:\"view\": where the person is looking (magerie import)", () => {
    // World view: x 1000..1800, y 500..1100 at scale 1.
    const VIEW = { x: -1000, y: -500, scale: 1, width: 800, height: 600 }

    test("an empty view: centred in it, selected, the view left alone", async () => {
        const out = await placedImport(VIEW, []); if (!out) return skip(missing("gpu-png-export"))
        const { node, bridge } = out
        const cx = node.x + (node.width ?? 0) / 2, cy = node.y + (node.height ?? 0) / 2
        expect(Math.abs(cx - 1400) <= 1 && Math.abs(cy - 800) <= 1).toBe(true)
        expect(bridge.selected).toEqual([[node.id]])
        expect(out.selectedAtOnce).toBe(0)
        expect(bridge.framed.length).toBe(0)
    })

    test("a node in the middle of the view: the picture lands beside it, still in view", async () => {
        const blocker = { id: "blocker", type: "image", x: 1200, y: 600, width: 400, height: 400, params: {} } as unknown as GraphNode
        const out = await placedImport(VIEW, [blocker]); if (!out) return skip(missing("gpu-png-export"))
        const { node, bridge } = out
        expect(overlaps(node, blocker)).toBe(false)
        expect(node.x >= 1000 && node.y >= 500 && node.x + (node.width ?? 0) <= 1800 && node.y + (node.height ?? 0) <= 1100).toBe(true)
        expect(bridge.selected).toEqual([[node.id]])
        expect(bridge.framed.length).toBe(0)
    })

    test("a view too small to show it: framed, so the person sees it arrive", async () => {
        const out = await placedImport({ x: 0, y: 0, scale: 4, width: 40, height: 40 }, []); if (!out) return skip(missing("gpu-png-export"))
        expect(out.bridge.framed.length).toBe(1)
        expect(out.bridge.selected).toEqual([[out.node.id]])
    })

    test("a position wins over place, and nothing is selected or framed", async () => {
        const out = await placedImport(VIEW, [], { position: { x: 7, y: 9 } }); if (!out) return skip(missing("gpu-png-export"))
        expect([out.node.x, out.node.y]).toEqual([7, 9])
        expect(out.bridge.selected.length).toBe(0)
        expect(out.bridge.framed.length).toBe(0)
    })
})

// The production wiring: useMCPServer hands the live document to the tool

const PORT = TEST_PORTS.importEmbeds

function Harness({ docHandleRef, dispatched }: { docHandleRef: { current: DocumentHandle | null }; dispatched: NodeGraphAction[] }) {
    const ref = <T,>(v: T) => ({ current: v })
    useMCPServer({
        graphRef: ref({ nodes: [], connections: [] }),
        subgraphPathRef: ref([]),
        reconstructRootGraph: () => ({ nodes: [], connections: [] }),
        documentNameRef: ref("test"),
        filePathRef: ref(null),
        isDirtyRef: ref(false),
        dispatchGraphActionRef: ref((a: NodeGraphAction) => { dispatched.push(a) }),
        graphBridgeRef: ref(null),
        docHandleRef,
        pipelineEngine: { getState: () => ({ status: "idle", nodeStates: new Map() }), on: () => () => {} } as never,
        getNodeOutput: () => null,
        execute: () => {},
        graphUndoRef: ref(null),
        graphRedoRef: ref(null),
        graphUndoStateRef: ref(null),
        playbackStore: {} as never,
        isPlayingRef: ref(false),
        playRef: ref(() => {}),
        pauseRef: ref(() => {}),
        seekTime: async () => {},
        agentServerEnabled: true,
        registerWithClaudeCode: false,
        mcpServerPort: PORT,
    })
    return <View testID="import-embeds-harness" style={{ width: 40, height: 40 }} />
}

async function cliCall(token: string, body: unknown): Promise<{ status: number; body: string }> {
    let out = { status: -1, body: "" }
    let done = false
    magerie.http.request({
        url: `http://127.0.0.1:${PORT}/cli`, method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body), timeoutSeconds: 5,
    }, r => { out = { status: r.status, body: r.body ?? "" }; done = true })
    const start = Date.now()
    while (!done && Date.now() - start < 8000) {
        flushAll()
        await new Promise(r => setTimeout(r, 16))
    }
    return out
}

describe("import_images through the running agent server embeds into the open document", () => {
    afterEach(() => { stopMCPTransport(); _setAgentAccessDirForTests(null) })

    test("an HTTP import lands as an asset of the live document", async () => {
        const path = writePng("http"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("http")
        const dir = magerie.fs.join(magerie.fs.tempDir, `mcp-import-embeds-agent-${Date.now()}`, ".magerie")
        _setAgentAccessDirForTests(dir)
        try {
            const dispatched: NodeGraphAction[] = []
            mountTestHarness(<Harness docHandleRef={{ current: doc }} dispatched={dispatched} />)
            flushAll()
            expect(isMCPTransportRunning()).toBe(true)
            const tok = magerie.fs.readFile(magerie.fs.join(dir, "mcp-token"))
            expect(tok.ok).toBe(true)
            const res = await cliCall(tok.ok ? tok.value.trim() : "", { op: "call", tool: "import_images", args: { images: [{ filePath: path }] } })
            expect(res.status).toBe(200)
            const node = addedNode(dispatched)
            expect(node !== undefined).toBe(true)
            const ref = (node!.params as { assetRef: string }).assetRef
            expect(ref.startsWith("assets/")).toBe(true)
            expect(doc.readAsset(ref) !== null).toBe(true)
        } finally { doc.close() }
    })
})

// The other door: a user's drop, through the refactored builder

describe("a user's image drop still embeds, and matches the agent's import", () => {
    test("drop and import_images give the same asset kind, canvas and node size", async () => {
        const path = writePng("drop"); if (!path) return skip(missing("gpu-png-export"))
        const doc = makeDoc("drop")
        try {
            const dropped: GraphNode[] = []
            mountTestHarness(
                <DocumentProvider handle={doc}>
                    <NodeGraphWithProviders
                        initialGraph={{ nodes: [], connections: [] }}
                        onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") dropped.push(...(a as { nodes: GraphNode[] }).nodes) }}
                    />
                </DocumentProvider>
            )
            advanceFrames(3)
            expect(fileDrop("node-graph", [path])).toBe(true)
            const start = Date.now()
            while (dropped.length === 0 && Date.now() - start < 4000) { await new Promise(r => setTimeout(r, 5)); flushAll() }
            const viaDrop = dropped.find(n => n.type === "image")
            expect(viaDrop !== undefined).toBe(true)
            const pd = viaDrop!.params as { assetRef: string; canvasWidth?: number; canvasHeight?: number }
            expect(pd.assetRef.startsWith("assets/")).toBe(true)
            expect(doc.readAsset(pd.assetRef) !== null).toBe(true)

            const dispatched: NodeGraphAction[] = []
            importThroughTool(refsFor(doc, dispatched), path)
            const viaTool = addedNode(dispatched)!
            const pt = viaTool.params as { canvasWidth?: number; canvasHeight?: number }
            expect([pd.canvasWidth, pd.canvasHeight]).toEqual([W, H])
            expect([pt.canvasWidth, pt.canvasHeight]).toEqual([W, H])
            expect([viaDrop!.width, viaDrop!.height]).toEqual([viaTool.width, viaTool.height])
        } finally { doc.close() }
    })
})
