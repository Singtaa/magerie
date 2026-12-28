// MCP Server Tests
// Tests the MCP server protocol logic with a mock MCPContext.

import { describe, describeIf, test, expect, stubNative } from "./framework"
import { createMCPServer, createMCPContext, BOARD_INSTRUCTIONS, boardInstructions, getAllTools, handleCliRequest } from "../src/mcp"
import { VOICE_LISTEN_LINE, VOICE_SKILL_MD } from "../src/voice"
import type { MCPAppRefs } from "../src/mcp/types"
import { PORT_TYPES } from "../src/graph-model"
import { NODE_CATEGORIES, getNodeRegistry } from "../src/nodes"
import type {
    MCPContext,
    JSONRPCRequest,
    JSONRPCResponse,
    JSONRPCNotification,
    WindowInfo,
    GraphSnapshot,
    NodeSnapshot,
    OutputSnapshot,
    PipelineSnapshot,
    NodeCatalogEntry,
    UndoSnapshot,
} from "../src/mcp"

// Mock MCPContext

function createMockContext(overrides?: Partial<MCPContext>): MCPContext {
    const eventCallbacks = new Map<string, Set<Function>>()

    const defaultContext: MCPContext = {
        renameBoard: (_windowId: string, name: string) => ({ success: true, name }),
        workingSize: () => ({ success: true, size: "Full" }),
        listWindows() {
            return [
                {
                    id: "win-1",
                    documentName: "Untitled",
                    filePath: null,
                    isDirty: false,
                    isActive: true,
                    viewport: { x: 0, y: 0, scale: 1, width: 1200, height: 800 },
                    userGraphPath: [],
                },
            ]
        },
        getActiveWindowId() { return "win-1" },
        levelNodes(windowId: string) { return windowId === "win-1" ? [{ id: "noise-1", label: "Noise" }, { id: "blur-1", label: "Blur" }] : null },
        getGraph(windowId: string): GraphSnapshot | null {
            if (windowId !== "win-1") return null
            return {
                graphPath: [],
                isUserLevel: true,
                nodes: [
                    {
                        id: "noise-1",
                        type: "noise",
                        label: "Noise",
                        position: { x: 0, y: 0 },
                        dimensions: { width: 264, height: 200 },
                        params: { type: "perlin", scale: 50, seed: 42 },
                        inputs: [],
                        outputs: [{ id: "out-image", name: "Image", type: "image", connected: true }],
                        isHidden: false,
                        isSelected: false,
                        isInViewport: true,
                    },
                    {
                        id: "blur-1",
                        type: "blur",
                        label: "Blur",
                        position: { x: 300, y: 0 },
                        dimensions: { width: 264, height: 200 },
                        params: { radius: 5, quality: "medium" },
                        inputs: [{ id: "in-image", name: "Image", type: "image", connected: true }],
                        outputs: [{ id: "out-image", name: "Image", type: "image", connected: false }],
                        isHidden: false,
                        isSelected: true,
                        isInViewport: true,
                    },
                ],
                connections: [
                    { id: "conn-1", fromNodeId: "noise-1", fromPortId: "out-image", toNodeId: "blur-1", toPortId: "in-image" },
                ],
                viewport: { x: 0, y: 0, scale: 1, width: 1200, height: 800 },
                visibleNodeIds: ["noise-1", "blur-1"],
                selectedNodeIds: ["blur-1"],
            }
        },
        applyGraphVerb(_wid, action) {
            if (action.action === "addNode") return { action: "addNode", success: true, id: `${action.type}-new-1` }
            if (action.action === "addConnection") return { action: "addConnection", success: true, id: "conn-new-1" }
            if (action.action === "convertToSubgraph" || action.action === "exportOpenPorts") return { action: action.action, success: false, error: "not in this mock" }
            return { action: action.action, success: true }
        },
        triggerNodeButton() { return true },
        pressNodeButton() { return { triggered: true } },
        triggerNodeButtonAndWait() { return Promise.resolve({ triggered: true, noCompletionContract: true }) },
        duplicateNodes() { return null },
        setSelection() { return true },
        imageLayerAction() { return { ok: true, undoSteps: 1 } },
        getUserGraphPath() { return [] },
        getNodeSnapshot() { return null },
        applyStoredGraphActions(_wid, _path, actions) {
            return actions.map((a, i) => ({
                index: i,
                action: (a as { action?: string }).action ?? "unknown",
                success: false,
                error: "stored-graph edits not supported by this mock",
            }))
        },
        frameNodes() { return true },
        async pictureBoard() { return { ok: false as const, error: "not in this mock" } },
        async waitIdle() { return { success: false, error: "not in this mock" } },
        getNodeOutput(_wid, nodeId): OutputSnapshot | null {
            return {
                nodeId,
                portId: "out-image",
                type: "image",
                image: { width: 512, height: 512 },
            }
        },
        getPipelineState(): PipelineSnapshot | null {
            return {
                status: "idle",
                nodeStates: { "noise-1": "clean", "blur-1": "clean" },
                errors: {},
                waiting: {},
            }
        },
        transportAction() {
            return { isPlaying: false, time: 0, monitors: [] }
        },
        searchNodes(query) {
            const all: NodeCatalogEntry[] = [
                {
                    type: "blur",
                    displayName: "Blur",
                    description: "Gaussian blur filter",
                    category: "FILTERS",
                    inputs: [{ id: "in-image", name: "Image", type: "image" }],
                    outputs: [{ id: "out-image", name: "Image", type: "image" }],
                    parameters: { radius: { type: "slider", label: "Radius" } },
                },
                {
                    type: "noise",
                    displayName: "Noise",
                    description: "Procedural noise generator",
                    category: "GENERATORS",
                    inputs: [],
                    outputs: [{ id: "out-image", name: "Image", type: "image" }],
                    parameters: { type: { type: "select", label: "Type" } },
                },
            ]
            if (!query) return all
            return all.filter(n => n.displayName.toLowerCase().includes(query.toLowerCase()) ||
                n.description.toLowerCase().includes(query.toLowerCase()))
        },
        undo() { return true },
        redo() { return true },
        peekHistory() { return null },
        getUndoState(): UndoSnapshot {
            return { canUndo: true, canRedo: false, undoCount: 3, redoCount: 0 }
        },
        importImage(_wid, _path) { return "image-new-1" },
        importVideo() { return Promise.reject(new Error("No video in this mock.")) },
        importAudio() { return Promise.reject(new Error("No sound in this mock.")) },
        importModel() { return Promise.reject(new Error("No model in this mock.")) },
        importTable() { throw new Error("No table in this mock.") },
        exportNodeOutput() { return { success: true } },
        paintStrokes() { return { ok: true, strokes: 1, points: 2, texW: 512, texH: 512 } },
        saveDocument() { return { success: true } },
        newDocument() { return { success: true } },
        async openDocument(_w, filePath) { return { success: true, filePath } },
        quitApp() { return { success: false, error: "not headless" } },
        isHeadless() { return false },
        async answerRecovery() { return { success: false, error: "no dialog in the mock" } },
        editMesh() { return { success: true, opsApplied: 1, undoSteps: 1, made: { verts: [], edges: [], faces: [] }, results: [] } },
        retargetMesh() { return { error: "No rigged mesh in this mock." } },
        readMesh() { return { error: "no mesh in the mock" } },
        editSheet() { return { success: false, error: "no sheet in the mock" } },
        editScene() { return { success: false, error: "no scene in the mock", opsApplied: 0, undoSteps: 0 } },
        readScene() { return { error: "no scene in the mock" } },
        readMeshArrays() { return { error: "no mesh in the mock" } },
        checkMesh() { return { error: "no mesh in the mock" } },
        checkMeshPoses() { return { error: "no mesh in the mock" } },
        bakeMeshMaps() { return { error: "no mesh in the mock" } },
        addPicture() { return { nodeId: "image-new-2" } },
        pictureMesh() { return null },
        readPixels() { return { ok: false, error: "no pixels here" } },
        pictureSheet() { return { ok: false as const, error: "no mesh in the mock" } },
        exportMesh() { return { success: false, error: "no mesh in the mock" } },
        conformMesh() { return { success: false, error: "no mesh in the mock", dryRun: false, template: "humanoid", undoSteps: 0 } },
        on(event: string, callback: Function) {
            if (!eventCallbacks.has(event)) eventCallbacks.set(event, new Set())
            eventCallbacks.get(event)!.add(callback)
            return () => { eventCallbacks.get(event)?.delete(callback) }
        },
    }

    return { ...defaultContext, ...overrides }
}

// Helper: send a request and get a response

function request(server: ReturnType<typeof createMCPServer>, method: string, params?: Record<string, unknown>): JSONRPCResponse {
    const msg: JSONRPCRequest = {
        jsonrpc: "2.0",
        id: Math.random(),
        method,
        params,
    }
    return server.handleMessage(msg) as JSONRPCResponse
}

/** Create a server that's already initialized (for tool/resource tests) */
function createInitializedServer(ctx?: ReturnType<typeof createMockContext>): ReturnType<typeof createMCPServer> {
    const server = createMCPServer(ctx ?? createMockContext())
    request(server, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0" },
    })
    return server
}

// Tests

describe("MCP Server", () => {

    // Initialization

    describe("initialization", () => {
        test("initialize carries the orientation instructions when configured (#618)", () => {
            const bare = createMCPServer(createMockContext())
            const bareRes = request(bare, "initialize", {
                protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" },
            })
            expect((bareRes.result as Record<string, unknown>).instructions).toBe(undefined)

            const oriented = createMCPServer(createMockContext(), { instructions: BOARD_INSTRUCTIONS })
            const res = request(oriented, "initialize", {
                protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" },
            })
            const text = (res.result as Record<string, unknown>).instructions as string
            expect(typeof text).toBe("string")
            // The agent's first moves and the docs it must read before coding.
            expect(text.includes("magerie://windows")).toBe(true)
            expect(text.includes("magerie://docs/script-api")).toBe(true)
            expect(text.includes("zoomToFit")).toBe(true)
        })

        test("the orientation says what the graph resource, the CLI and undo really do (agent review, plan item 1)", () => {
            // docs/agent-review.md Part 3 items 1, 5 and A6: the graph
            // resource is always the ROOT board (resources.ts), the magerie
            // command works from any terminal since D2, and a batch into a
            // level the user is not viewing is one undo step, not one per
            // action.
            const t = BOARD_INSTRUCTIONS
            expect(t.includes("the user is looking at")).toBe(false)
            expect(t.includes("ROOT")).toBe(true)
            expect(t.includes("userGraphPath")).toBe(true)
            expect(t.includes("Inside a Magerie terminal")).toBe(false)
            expect(t.includes("from any terminal")).toBe(true)
            expect(t.includes("every action is one undo step")).toBe(false)
            expect(t.includes("one undo step for the whole batch")).toBe(true)
        })

        // A fresh agent checking a picture looked the API up for half its
        // calls; the orientation every harness folds in names the checks, so
        // no lookup comes first.
        test("the orientation carries the picture-check recipe: stats with a box and a mask, compare, a crop to a file", () => {
            const t = BOARD_INSTRUCTIONS
            expect(t.includes("not Python")).toBe(true)
            expect(t.includes("stats(picture, { box: { x, y, width, height }, mask:")).toBe(true)
            expect(t.includes("picture.compare(a, b)")).toBe(true)
            expect(t.includes("meanDiff (the mean step of R, G and B, 0 to 1")).toBe(true)
            expect(t.includes("exportImage({ width, height, rgba: pixels({ file }).rgba.subarray(")).toBe(true)
            expect(t.includes("default 256 a side")).toBe(true)
            expect(t.includes("magerie run --help")).toBe(true)
        })

        test("responds to initialize with protocol version and capabilities", () => {
            const server = createMCPServer(createMockContext())
            const res = request(server, "initialize", {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "test-client", version: "1.0" },
            })

            expect(res.error).toBe(undefined)
            const result = res.result as Record<string, unknown>
            expect(result.protocolVersion).toBe("2025-11-25")
            expect((result.serverInfo as Record<string, unknown>).name).toBe("magerie")

            const caps = result.capabilities as Record<string, unknown>
            const tools = caps.tools as Record<string, unknown>
            expect(tools.listChanged).toBe(true)
            const resources = caps.resources as Record<string, unknown>
            expect(resources.subscribe).toBe(true)
        })

        test("responds to ping", () => {
            const server = createMCPServer(createMockContext())
            const res = request(server, "ping")
            expect(res.error).toBe(undefined)
        })

        test("returns error for unknown method", () => {
            const server = createInitializedServer()
            const res = request(server, "nonexistent/method")
            expect(res.error).not.toBe(undefined)
            expect(res.error!.code).toBe(-32601)
        })

        test("rejects requests before initialization", () => {
            const server = createMCPServer(createMockContext())
            const res = request(server, "tools/list")
            expect(res.error).not.toBe(undefined)
            expect(res.error!.code).toBe(-32600) // INVALID_REQUEST
        })

        test("handles notification without response", () => {
            const server = createMCPServer(createMockContext())
            const notif: JSONRPCNotification = {
                jsonrpc: "2.0",
                method: "initialized",
            }
            const res = server.handleMessage(notif)
            expect(res).toBe(null)
        })
    })

    // Tool Listing

    describe("tools/list", () => {
        test("returns all registered tools", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/list")
            const result = res.result as { tools: Array<{ name: string }> }

            // 8 board tools, plus the 8-tool UI control group whenever the
            // native injection surface exists (always under --test).
            expect(result.tools.length).toBe(getAllTools().length)
            expect(result.tools.length >= 8).toBe(true)

            const names = result.tools.map(t => t.name)
            expect(names.includes("graph_action")).toBe(true)
            expect(names.includes("read_output")).toBe(true)
            expect(names.includes("transport")).toBe(true)
            expect(names.includes("search_nodes")).toBe(true)
            expect(names.includes("paint")).toBe(true)
            expect(names.includes("import_images")).toBe(true)
            expect(names.includes("undo_redo")).toBe(true)
            expect(names.includes("export_image")).toBe(true)
            expect(names.includes("mesh")).toBe(true)
        })

        test("each tool has description and inputSchema", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/list")
            const result = res.result as { tools: Array<{ name: string; description: string; inputSchema: unknown }> }

            for (const tool of result.tools) {
                expect(typeof tool.description).toBe("string")
                expect(tool.description.length > 0).toBe(true)
                expect(typeof tool.inputSchema).toBe("object")
            }
        })

        test("search_nodes filter enums match the runtime unions (drift pin)", () => {
            // The enums drifted twice as hand-copied literals (renderer2d/
            // material, then imageArray). They now derive from PORT_TYPES /
            // NODE_CATEGORIES; this pins against a regression to literals.
            const server = createInitializedServer()
            const res = request(server, "tools/list")
            const tools = (res.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }> }).tools
            const search = tools.find(t => t.name === "search_nodes")
            expect(search !== undefined).toBe(true)
            const props = search!.inputSchema.properties
            expect(props.inputType.enum).toEqual([...PORT_TYPES])
            expect(props.outputType.enum).toEqual([...PORT_TYPES])
            expect(props.category.enum).toEqual([...NODE_CATEGORIES])
        })

        test("tools returning structuredContent declare an outputSchema (P3)", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/list")
            const tools = (res.result as { tools: Array<{ name: string; outputSchema?: unknown }> }).tools
            for (const name of ["graph_action", "read_output", "search_nodes", "import_images", "undo_redo", "export_image"]) {
                const tool = tools.find(t => t.name === name)
                expect(typeof tool?.outputSchema).toBe("object")
            }
        })

        test("a stray cursor on a list method is rejected with -32602 (P3)", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/list", { cursor: "bogus" })
            expect(res.error?.code).toBe(-32602)
        })
    })

    // graph_action Tool

    describe("graph_action", () => {
        test("rejects a batch larger than the cap", () => {
            const server = createInitializedServer()
            const actions = Array.from({ length: 501 }, () => ({ action: "addNode", type: "blur", position: { x: 0, y: 0 } }))
            const res = request(server, "tools/call", { name: "graph_action", arguments: { actions } })
            const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
            expect(result.isError).toBe(true)
            expect(result.content[0].text).toContain("Too many actions")
        })

        test("adds a single node", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "addNode", type: "blur", position: { x: 100, y: 200 } },
                    ],
                },
            })

            const result = res.result as { structuredContent: Record<string, unknown> }
            const structured = (res.result as { structuredContent: { success: boolean; results: Array<{ id: string }> } }).structuredContent
            expect(structured.success).toBe(true)
            expect(structured.results[0].id).toBe("blur-new-1")
        })

        test("batch with forward references", () => {
            let addedConnections: Array<{ from: string; to: string }> = []
            const ctx = createMockContext({
                applyGraphVerb(_wid, action) {
                    if (action.action === "addNode") return { action: "addNode", success: true, id: `${action.type}-gen-1` }
                    if (action.action === "addConnection") {
                        addedConnections.push({ from: action.fromNode, to: action.toNode })
                        return { action: "addConnection", success: true, id: "conn-gen-1" }
                    }
                    return { action: action.action, success: true }
                },
            })
            const server = createInitializedServer(ctx)

            const res = request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "addNode", type: "noise", position: { x: 0, y: 0 } },
                        { action: "addNode", type: "blur", position: { x: 300, y: 0 } },
                        { action: "addConnection", fromNode: "$0", fromPort: "out-image", toNode: "$1", toPort: "in-image" },
                    ],
                },
            })

            const structured = (res.result as { structuredContent: { success: boolean; results: unknown[] } }).structuredContent
            expect(structured.success).toBe(true)
            expect(structured.results.length).toBe(3)

            // Verify the connection used resolved IDs
            expect(addedConnections.length).toBe(1)
            expect(addedConnections[0].from).toBe("noise-gen-1")
            expect(addedConnections[0].to).toBe("blur-gen-1")
        })

        test("setParams changes node parameters", () => {
            let setParamsCall: { nodeId: string; params: Record<string, unknown> } | null = null
            const ctx = createMockContext({
                applyGraphVerb(_wid, action) {
                    if (action.action === "setParams") setParamsCall = { nodeId: action.nodeId, params: action.params }
                    return { action: action.action, success: true }
                },
            })
            const server = createInitializedServer(ctx)

            request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "setParams", nodeId: "blur-1", params: { radius: 20 } },
                    ],
                },
            })

            expect(setParamsCall).not.toBe(null)
            expect(setParamsCall!.nodeId).toBe("blur-1")
            expect(setParamsCall!.params.radius).toBe(20)
        })

        test("triggerButton triggers node button", () => {
            let triggered = false
            const ctx = createMockContext({
                pressNodeButton() {
                    triggered = true
                    return { triggered: true }
                },
            })
            const server = createInitializedServer(ctx)

            request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "triggerButton", nodeId: "shader-1", buttonKey: "compileButton" },
                    ],
                },
            })

            expect(triggered).toBe(true)
        })

        test("uses active window when windowId omitted", () => {
            let usedWindowId: string | null = null
            const ctx = createMockContext({
                applyGraphVerb(windowId, action) {
                    usedWindowId = windowId
                    return { action: action.action, success: true, id: "node-1" }
                },
            })
            const server = createInitializedServer(ctx)

            request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "addNode", type: "blur", position: { x: 0, y: 0 } },
                    ],
                },
            })

            expect(usedWindowId).toBe("win-1")
        })

        test("reports error for invalid forward reference", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "addConnection", fromNode: "$5", fromPort: "out", toNode: "blur-1", toPort: "in" },
                    ],
                },
            })

            const structured = (res.result as { structuredContent: { success: boolean; results: Array<{ success: boolean; error: string }> } }).structuredContent
            expect(structured.success).toBe(false)
            expect(structured.results[0].success).toBe(false)
        })

        test("returns error for empty actions array", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "graph_action",
                arguments: { actions: [] },
            })

            expect((res.result as { isError: boolean }).isError).toBe(true)
        })
    })

    // read_output Tool

    describe("read_output", () => {
        test("returns image output with dimensions", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "read_output",
                arguments: { nodeId: "noise-1" },
            })

            const structured = (res.result as { structuredContent: OutputSnapshot }).structuredContent
            expect(structured.type).toBe("image")
            expect(structured.image!.width).toBe(512)
            expect(structured.image!.height).toBe(512)
        })

        test("returns null for node with no cached output", () => {
            const ctx = createMockContext({
                getNodeOutput() { return null },
            })
            const server = createInitializedServer(ctx)

            const res = request(server, "tools/call", {
                name: "read_output",
                arguments: { nodeId: "nonexistent" },
            })

            const structured = (res.result as { structuredContent: { output: null } }).structuredContent
            expect(structured.output).toBe(null)
        })
    })

    // search_nodes Tool

    describe("search_nodes", () => {
        test("returns all nodes with no filters", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "search_nodes",
                arguments: {},
            })

            const structured = (res.result as { structuredContent: { count: number } }).structuredContent
            expect(structured.count).toBe(2)
        })

        test("filters by query string", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "search_nodes",
                arguments: { query: "blur" },
            })

            const structured = (res.result as { structuredContent: { count: number; nodes: Array<{ type: string }> } }).structuredContent
            expect(structured.count).toBe(1)
            expect(structured.nodes[0].type).toBe("blur")
        })
    })

    // import_images Tool

    describe("import_images", () => {
        test("imports multiple images and returns nodeIds", () => {
            let importCount = 0
            const ctx = createMockContext({
                importImage(_wid, filePath) {
                    importCount++
                    return `image-${importCount}`
                },
            })
            const server = createInitializedServer(ctx)

            const res = request(server, "tools/call", {
                name: "import_images",
                arguments: {
                    images: [
                        { filePath: "/tmp/a.png", position: { x: 0, y: 0 } },
                        { filePath: "/tmp/b.png", position: { x: 300, y: 0 } },
                    ],
                },
            })

            const structured = (res.result as { structuredContent: { imported: number; total: number } }).structuredContent
            expect(structured.imported).toBe(2)
            expect(structured.total).toBe(2)
        })
    })

    // undo_redo Tool

    describe("undo_redo", () => {
        test("performs undo and returns state", () => {
            let undoCalled = false
            const ctx = createMockContext({
                undo() { undoCalled = true; return true },
            })
            const server = createInitializedServer(ctx)

            const res = request(server, "tools/call", {
                name: "undo_redo",
                arguments: { direction: "undo" },
            })

            expect(undoCalled).toBe(true)
            const structured = (res.result as { structuredContent: { success: boolean } }).structuredContent
            expect(structured.success).toBe(true)
        })

        test("steps: applies N times and stops early when history runs out", () => {
            let undoCalls = 0
            const ctx = createMockContext({
                undo() { undoCalls++; return undoCalls <= 3 },
            })
            const server = createInitializedServer(ctx)

            const res = request(server, "tools/call", {
                name: "undo_redo",
                arguments: { direction: "undo", steps: 10 },
            })

            // 3 successful + the 4th that reported empty history.
            expect(undoCalls).toBe(4)
            const structured = (res.result as { structuredContent: { success: boolean; stepsApplied: number } }).structuredContent
            expect(structured.success).toBe(true)
            expect(structured.stepsApplied).toBe(3)
        })

        test("a steps value that is not 1 to 50 is refused and nothing runs (steps 0 undid one)", () => {
            let undoCalls = 0
            const server = createInitializedServer(createMockContext({ undo() { undoCalls++; return true } }))
            // Liveness: a good count reaches undo.
            request(server, "tools/call", { name: "undo_redo", arguments: { direction: "undo", steps: 1 } })
            expect(undoCalls).toBe(1)
            for (const steps of [0, -1, 2.5, 51, "3", null]) {
                const res = request(server, "tools/call", { name: "undo_redo", arguments: { direction: "undo", steps } })
                const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
                expect(result.isError).toBe(true)
                expect(result.content[0].text.includes("nothing ran")).toBe(true)
            }
            expect(undoCalls).toBe(1)
        })

        test("undoCount and redoCount are the board's own, or absent; never a stand-in 0", () => {
            const refs = (counts?: { undoCount: number; redoCount: number }): MCPAppRefs => ({
                getGraph: () => ({ nodes: [], connections: [] }),
                getDocumentName: () => "t.mage",
                getFilePath: () => null,
                getIsDirty: () => false,
                dispatchAction: () => {},
                getBridge: () => null,
                pipeline: { getNodeOutput: () => null, execute: () => {} },
                undo: () => {}, redo: () => {},
                getCanUndo: () => true, getCanRedo: () => true,
                ...(counts ? { getUndoCounts: () => counts } : {}),
            })
            const call = (r: MCPAppRefs) => {
                const server = createMCPServer(createMCPContext(r))
                request(server, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } })
                const res = request(server, "tools/call", { name: "undo_redo", arguments: { direction: "undo" } })
                return (res.result as { structuredContent: Record<string, unknown> }).structuredContent
            }
            const told = call(refs({ undoCount: 4, redoCount: 1 }))
            expect(told.canUndo).toBe(true)
            expect(told.undoCount).toBe(4)
            expect(told.redoCount).toBe(1)
            // A board that does not say: the fields are left out, so canUndo
            // true never stands beside an undoCount 0.
            const silent = call(refs())
            expect(silent.canUndo).toBe(true)
            expect("undoCount" in silent).toBe(false)
            expect("redoCount" in silent).toBe(false)
        })
    })

    // Resources

    describe("resources/list", () => {
        test("returns all static resources", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/list")
            const result = res.result as { resources: Array<{ uri: string }> }

            const uris = result.resources.map(r => r.uri)
            expect(uris.includes("magerie://windows")).toBe(true)
            expect(uris.includes("magerie://nodes/catalog")).toBe(true)
            expect(uris.includes("magerie://docs/paint-api")).toBe(true)
            expect(uris.includes("magerie://docs/graph-actions")).toBe(true)
            // The mailbox resource was removed with send_message: nothing in
            // the app consumed it (no Agent node / chat surface exists).
            expect(uris.includes("magerie://mailbox")).toBe(false)
        })

        test("graph-actions reference documents the renameNode label field", () => {
            // The field-test guess-and-retry case: renameNode wants `label`,
            // not `name` — the docs resource must say so.
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://docs/graph-actions" })
            const text = (res.result as { contents: Array<{ text: string }> }).contents[0].text
            expect(text.includes("renameNode")).toBe(true)
            expect(text.includes("`label`, not `name`")).toBe(true)
        })

        test("lists a concrete graph + pipeline resource per open window", () => {
            // Templated resources are invisible to clients that only call
            // resources/list; each open window must surface concrete entries.
            const server = createInitializedServer()
            const res = request(server, "resources/list")
            const result = res.result as { resources: Array<{ uri: string; name: string }> }

            const uris = result.resources.map(r => r.uri)
            expect(uris.includes("magerie://window/win-1/graph")).toBe(true)
            expect(uris.includes("magerie://window/win-1/pipeline")).toBe(true)
            const graphEntry = result.resources.find(r => r.uri === "magerie://window/win-1/graph")
            expect(graphEntry!.name.includes("active window")).toBe(true)
        })
    })

    describe("resources/templates/list", () => {
        test("returns resource templates", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/templates/list")
            const result = res.result as { resourceTemplates: Array<{ uriTemplate: string }> }

            const templates = result.resourceTemplates.map(t => t.uriTemplate)
            expect(templates.includes("magerie://window/{windowId}/graph")).toBe(true)
            expect(templates.includes("magerie://window/{windowId}/pipeline")).toBe(true)
        })
    })

    describe("resources/read", () => {
        test("reads windows resource", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://windows" })
            const result = res.result as { contents: Array<{ text: string }> }

            const data = JSON.parse(result.contents[0].text)
            expect(data.windows.length).toBe(1)
            expect(data.windows[0].id).toBe("win-1")
            expect(data.windows[0].isActive).toBe(true)
            // Discovery pointers: each window advertises its graph + pipeline URIs.
            expect(data.windows[0].graphUri).toBe("magerie://window/win-1/graph")
            expect(data.windows[0].pipelineUri).toBe("magerie://window/win-1/pipeline")
            // Which app this is (item 24).
            expect(data.instance.app).toBe("Magerie")
            expect(data.instance.pid).toBe(magerie.mcp.getPid())
        })

        test("reads graph resource for a window", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://window/win-1/graph" })
            const result = res.result as { contents: Array<{ text: string }> }

            const data = JSON.parse(result.contents[0].text)
            expect(data.nodes.length).toBe(2)
            expect(data.connections.length).toBe(1)
            expect(data.visibleNodeIds.length).toBe(2)
            expect(data.selectedNodeIds.length).toBe(1)
        })

        test("reads pipeline resource", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://window/win-1/pipeline" })
            const result = res.result as { contents: Array<{ text: string }> }

            const data = JSON.parse(result.contents[0].text)
            expect(data.status).toBe("idle")
        })

        test("reads node catalog", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://nodes/catalog" })
            const result = res.result as { contents: Array<{ text: string }> }

            const data = JSON.parse(result.contents[0].text)
            expect(data.totalCount).toBe(2)
        })

        test("returns error for unknown resource", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://nonexistent" })
            expect(res.error).not.toBe(undefined)
        })

        test("returns error for nonexistent window", () => {
            const server = createInitializedServer()
            const res = request(server, "resources/read", { uri: "magerie://window/nonexistent/graph" })
            const result = res.result as { contents: Array<{ text: string }> }

            const data = JSON.parse(result.contents[0].text)
            expect(data.error).not.toBe(undefined)
        })
    })

    // Subscriptions

    describe("subscriptions", () => {
        // Initialized server wired to an onPushSSE spy + SSE-client flag, plus a
        // captured graphChanged emitter. Notifications are delivered over SSE
        // only (no POST piggyback — 2025-11-25 forbids batch arrays).
        function makeSubServer(hasSSE: boolean) {
            let graphChangedCallback: ((windowId: string) => void) | null = null
            const ctx = createMockContext({
                on(event: string, callback: Function) {
                    if (event === "graphChanged") graphChangedCallback = callback as (windowId: string) => void
                    return () => {}
                },
            })
            const pushed: string[] = []
            const server = createMCPServer(ctx, { onPushSSE: (d) => pushed.push(d), hasSSEClients: () => hasSSE })
            request(server, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t" } })
            return { server, pushed, emitGraphChanged: (w: string) => graphChangedCallback?.(w) }
        }

        test("subscribe then a graph change delivers over SSE", () => {
            const { server, pushed, emitGraphChanged } = makeSubServer(true)
            request(server, "resources/subscribe", { uri: "magerie://window/win-1/graph" })
            emitGraphChanged("win-1")
            expect(pushed.length).toBe(1)
            const notif = JSON.parse(pushed[0]) as { method: string; params: { uri: string } }
            expect(notif.method).toBe("notifications/resources/updated")
            expect(notif.params.uri).toBe("magerie://window/win-1/graph")
        })

        test("no delivery without a subscription", () => {
            const { pushed, emitGraphChanged } = makeSubServer(true)
            emitGraphChanged("win-1")
            expect(pushed.length).toBe(0)
        })

        test("unsubscribe stops delivery", () => {
            const { server, pushed, emitGraphChanged } = makeSubServer(true)
            request(server, "resources/subscribe", { uri: "magerie://window/win-1/graph" })
            request(server, "resources/unsubscribe", { uri: "magerie://window/win-1/graph" })
            emitGraphChanged("win-1")
            expect(pushed.length).toBe(0)
        })

        test("no SSE client: notification is dropped, never piggybacked (no batch array)", () => {
            const { server, pushed, emitGraphChanged } = makeSubServer(false)
            request(server, "resources/subscribe", { uri: "magerie://window/win-1/graph" })
            emitGraphChanged("win-1")
            expect(pushed.length).toBe(0)
        })
    })

    // Unknown tool

    describe("error handling", () => {
        test("returns JSON-RPC error for unknown tool", () => {
            const server = createInitializedServer()
            const res = request(server, "tools/call", {
                name: "nonexistent_tool",
                arguments: {},
            })

            expect(res.error).not.toBe(undefined)
            expect(res.error!.code).toBe(-32602) // INVALID_PARAMS
        })

        test("tool handler error returns isError result", () => {
            const ctx = createMockContext({
                getActiveWindowId() { return null },
            })
            const server = createInitializedServer(ctx)

            const res = request(server, "tools/call", {
                name: "graph_action",
                arguments: {
                    actions: [{ action: "addNode", type: "blur", position: { x: 0, y: 0 } }],
                },
            })

            const result = res.result as { isError: boolean }
            expect(result.isError).toBe(true)
        })
    })
})

describeIf(typeof magerie.voice !== "undefined", "MCP Server: connecting to Voice Notes", () => {
    // An agent without the magerie-voice skill, or running before it was written. Codex shows its
    // model only the first 200 to 400 characters, so the sentence is whole within the first 200.
    test("\"connect to Magerie\" is the orientation's first sentence, and its doc is the skill's own words, only where Voice Notes can run", () => {
        const uri = "magerie://docs/voice-notes"
        let why = ""
        stubNative(magerie.voice, "availability", () => why)
        stubNative(magerie.voice, "needsModel", () => false)
        const server = createMCPServer(createMockContext(), { instructions: boardInstructions })
        const hello = () => (request(server, "initialize", {
            protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" },
        }).result as { instructions: string }).instructions
        const lists = () => (request(server, "resources/list").result as { resources: { uri: string }[] }).resources.some((r) => r.uri === uri)

        const text = hello()
        const first = text.slice(0, text.indexOf(". ") + 1)
        expect(first.includes("\"connect to Magerie\"")).toBe(true)
        expect(first.includes(uri)).toBe(true)
        expect(first.length).toBeLessThanOrEqual(200)
        expect(text.endsWith(BOARD_INSTRUCTIONS)).toBe(true)
        expect(lists()).toBe(true)
        const doc = (request(server, "resources/read", { uri }).result as { contents: { text: string }[] }).contents[0].text
        expect(doc.startsWith("# Magerie Voice Notes: connect and disconnect")).toBe(true)
        expect(VOICE_SKILL_MD.endsWith(doc)).toBe(true)
        expect(doc.includes(VOICE_LISTEN_LINE)).toBe(true)

        why = "Voice Notes needs macOS 26 or later."
        expect(hello()).toBe(BOARD_INSTRUCTIONS)
        expect(lists()).toBe(false)
        expect(request(server, "resources/read", { uri }).error !== undefined).toBe(true)
    })
})

describe("MCP Server — incoming response routing", () => {
    test("a stray JSON-RPC response is recognized (not treated as a request)", () => {
        const server = createInitializedServer()
        // A response carrying result/error and an id must not error or be
        // misrouted; handleMessage returns null for it.
        const out = server.handleMessage({ jsonrpc: "2.0", id: 999, result: {} } as unknown as JSONRPCResponse)
        expect(out).toBe(null)
    })
})

// docs/agent-review.md Part 3 items 5-7 (plan item 2): tool and node text an
// agent reads must say what the code does. Each pin names the behaviour the
// old text contradicted.
describe("MCP tool text matches behaviour (agent plan item 2)", () => {
    const tool = (name: string) => getAllTools().find(t => t.definition.name === name)!.definition
    const docs = (uri: string) => {
        const res = request(createInitializedServer(), "resources/read", { uri })
        return (res.result as { contents: Array<{ text: string }> }).contents[0].text
    }

    test("addConnection says an invalid wire fails with an error, not null", () => {
        const d = tool("graph_action").description
        expect(d.includes("returns null on an invalid wire")).toBe(false)
        expect(d.includes("an invalid wire fails with an error")).toBe(true)
    })

    test("duplicateNodes says it copies Image layers only", () => {
        const d = tool("graph_action").description
        expect(d.includes("and painted layer content;")).toBe(false)
        expect(d.includes("Image nodes' painted layers")).toBe(true)
    })

    test("paint and the paint docs give the undo_redo cap for reverting a call", () => {
        // undo_redo takes at most 50 steps (tools.ts) and the canvas keeps 100
        // entries, so "revert the whole call" in one step is not always true.
        expect(tool("paint").description.includes("at most 50 steps")).toBe(true)
        const text = docs("magerie://docs/paint-api")
        expect(text.includes("revert the whole call cleanly")).toBe(false)
        expect(text.includes("at most 50 steps")).toBe(true)
    })

    test("the 2000-point cap says fill expansion counts", () => {
        expect(tool("paint").description.includes("fill scan lines count")).toBe(true)
        expect(docs("magerie://docs/paint-api").includes("fill scan lines count")).toBe(true)
    })

    test("import_images says where an omitted position lands", () => {
        const def = tool("import_images")
        const schema = JSON.stringify(def.inputSchema)
        expect(schema.includes("Omit for automatic placement on a visible board, or the origin without a view.")).toBe(true)
    })

    test("export_image names the Windows EXR gap and the absolute, extension-bearing path", () => {
        const def = tool("export_image")
        expect(def.description.includes("EXR (macOS only")).toBe(true)
        const schema = JSON.stringify(def.inputSchema)
        expect(schema.includes("or png")).toBe(false)
        expect(schema.includes("absolute path")).toBe(true)
    })

    test("paint tells the agent to bring the node into view before drawing (item 5)", () => {
        // Windows matrix: two agents painted a node that sat off-screen or
        // under the toolbar and framed it only after the call; the two that
        // framed first were watched whole.
        expect(tool("paint").description.includes("zoomToFit the node BEFORE painting")).toBe(true)
        expect(docs("magerie://docs/paint-api").includes("zoomToFit")).toBe(true)
    })

    test("paint says its output is final only when the call returns (item 10)", () => {
        // Part 2 main-T1-2: a read_output sent mid-call showed the node as it
        // was before the call.
        expect(tool("paint").description.includes("The output is final only then")).toBe(true)
        expect(docs("magerie://docs/paint-api").includes("The output is final ONLY then")).toBe(true)
    })

    test("paint asks to keep the live pace while a person watches (item 10)", () => {
        // After item 12, 4 of 4 cold agents chose pace: "instant" with the
        // user watching; the text offered it with no reason not to.
        expect(tool("paint").description.includes("keep that live pace while a person watches")).toBe(true)
        expect(docs("magerie://docs/paint-api").includes("Keep the live pace while a person watches")).toBe(true)
    })

    test("paint says a bigger brush fills with fewer scan lines and spreads past the points (item 10)", () => {
        expect(tool("paint").description.includes("Scan lines sit one brush radius apart")).toBe(true)
        expect(docs("magerie://docs/paint-api").includes("fill a large region with a big")).toBe(true)
    })

    test("the paint workflow's first step covers Flipbooks (item 10)", () => {
        expect(docs("magerie://docs/paint-api").includes("Flipbook to animate (type \"flipbook\"")).toBe(true)
    })

    test("paint names what interrupts it after item 15, and a scripted agent's way out (item 10)", () => {
        // Item 15: a pan or zoom no longer stops a paced call, so "touches the
        // board" overstated it; "Ask before painting again" left a claude -p
        // agent with no one to ask.
        const d = tool("paint").description
        expect(d.includes("touches the board")).toBe(false)
        expect(d.includes("a pan or zoom does not count")).toBe(true)
        expect(docs("magerie://docs/paint-api").includes("touches the board")).toBe(false)

        const ctx = createMockContext({
            paintStrokes() { return { ok: true, strokes: 3, points: 12, texW: 512, texH: 512, undoEntries: 1, paced: true, interrupted: true, landed: 1 } },
        })
        const res = request(createInitializedServer(ctx), "tools/call", { name: "paint", arguments: { nodeId: "n1", strokes: [] } })
        const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
        expect(result.isError === true).toBe(false)
        const summary = JSON.parse(result.content[0].text) as { interrupted?: boolean; note?: string }
        expect(summary.interrupted).toBe(true)
        expect(summary.note!.includes("1 of 3 strokes landed")).toBe(true)
        expect(summary.note!.includes("The user took over")).toBe(true)
        expect(summary.note!.includes("with no one to ask, stop")).toBe(true)
    })
})

describe("MCP tool text: the Terminal node (agent plan item 2)", () => {
    test("the Terminal node no longer says macOS only", () => {
        const d = getNodeRegistry().get("terminal")!.description
        expect(d.includes("Currently on macOS")).toBe(false)
        expect(d.includes("terminal")).toBe(true)
    })
})

// Agent plan item 6: a wrong guess gets an error that names the right form.
describe("MCP errors name the right form (agent plan item 6)", () => {
    const readError = (uri: string) => {
        const res = request(createInitializedServer(), "resources/read", { uri })
        expect(res.error !== undefined).toBe(true)
        return res.error!.message
    }
    const toolError = (name: string, args: Record<string, unknown>) => {
        const res = request(createInitializedServer(), "tools/call", { name, arguments: args })
        const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
        expect(result.isError).toBe(true)
        return result.content[0].text
    }

    test("a subgraph asked for with a query string names the path form, id filled in", () => {
        // 4 of 4 T2 agents first tried ?graphPath=<id> or ?path=<id>.
        expect(readError("magerie://window/w1/graph?graphPath=sg1")).toContain("magerie://window/w1/graph/sg1")
        expect(readError("magerie://window/w1/graph?path=sg1,sg2")).toContain("magerie://window/w1/graph/sg1/sg2")
        expect(readError("magerie://window/w1/graph?")).toContain("magerie://window/w1/graph/<subgraphNodeId>")
        // Only a path-naming key fills the ids in.
        expect(readError("magerie://window/w1/graph?windowId=w1&graphPath=sg1")).toContain("magerie://window/w1/graph/sg1 ")
        const depth = readError("magerie://window/w1/graph?depth=2")
        expect(depth).toContain("magerie://window/w1/graph/<subgraphNodeId>")
        expect(depth.includes("graph/2")).toBe(false)
    })

    test("any other unmatched URI lists the URI forms that exist", () => {
        const msg = readError("magerie://window/w1/nodes")
        expect(msg).toContain("No handler for resource")
        expect(msg).toContain("magerie://window/{windowId}/node/{nodeId}")
    })

    test("a missing argument names the sent key it resembles", () => {
        // 2 of 2 Windows CLI runs sent `path` to export_image.
        expect(toolError("export_image", { nodeId: "n1", path: "/tmp/out.png" }))
            .toContain('"path": did you mean "filePath"?')
        expect(toolError("export_image", { node_id: "n1", filePath: "/tmp/out.png" }))
            .toContain('"node_id": did you mean "nodeId"?')
    })

    test("with nothing to match, a missing argument lists what the tool takes", () => {
        const msg = toolError("export_image", { nodeId: "n1", destination: "/tmp/out.png" })
        expect(msg).toContain("Missing required parameter: filePath")
        expect(msg).toContain("export_image takes: ")
        expect(msg).toContain("unknown: destination")
    })

    test("a tool error that is not a missing argument is left as it was", () => {
        const server = createInitializedServer(createMockContext({ getActiveWindowId: () => null }))
        const res = request(server, "tools/call", { name: "export_image", arguments: { nodeId: "n1", filePath: "/tmp/out.png", path: "/tmp/out.png" } })
        const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
        expect(result.isError).toBe(true)
        const msg = result.content[0].text
        expect(msg).toContain("No active window")
        expect(msg.includes("did you mean")).toBe(false)
        expect(msg.includes("takes:")).toBe(false)
    })
})

// Agent plan item 21: item 19's re-measure had 4 of 4 Windows agents' first
// inline-JSON call fail on "request body is not JSON"; every one recovered
// through a file or stdin on its own. The answer now names both.
describe("the /cli answer to a body that is not JSON names @file and stdin (item 21)", () => {
    test("names both ways out", async () => {
        const res = await handleCliRequest(createMCPServer(createMockContext()), "{op:call,tool:graph_action,args:{actions:[]}}", { initialized: false })
        expect(res.status).toBe(400)
        expect(res.body).toContain("not JSON")
        expect(res.body).toContain("@file")
        expect(res.body).toContain("pipe them in with -")
    })
})
