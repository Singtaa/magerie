import { afterEach, auditLayout, describe, elementExists, expect, expectElement, flushTimers, getRect, settle, test } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { TEST_PORTS } from "./ports"
import { stopMCPTransport } from "../src/mcp"
import { _activeMCPServerForTests, visibleFreeSpot } from "../src/mcp/testing"
import type { JSONRPCRequest, JSONRPCResponse, ToolCallResult } from "../src/mcp"

type Rect = ReturnType<typeof getRect>

function intersects(a: Rect, b: Rect): boolean {
    return a.x < b.x + b.width && b.x < a.x + a.width
        && a.y < b.y + b.height && b.y < a.y + a.height
}

describe("automatic node placement on the visible board", () => {
    afterEach(async () => {
        await flushTimers()
        stopMCPTransport()
    })

    test("a script add clears the board name, toolbars and existing nodes", async () => {
        mountProductionApp({
            windowSize: { width: 1280, height: 800 },
            settings: {
                agentServerEnabled: true, registerWithClaudeCode: false, registerWithCodex: false,
                mcpServerPort: TEST_PORTS.visibleNodePlacement,
            },
        })
        const pill = "titlebar-document-name-button"
        expectElement(pill).toBeVisible()
        const server = _activeMCPServerForTests()!
        let requestId = 0
        async function request(method: string, params: JSONRPCRequest["params"]): Promise<unknown> {
            const response = await server.handleMessage({ jsonrpc: "2.0", id: ++requestId, method, params } as JSONRPCRequest) as JSONRPCResponse
            return response.result
        }
        await request("initialize", {})

        // The old row started at the right of this node, directly under the board name.
        const seed = await request("tools/call", {
            name: "graph_action",
            arguments: { actions: [{ action: "addNode", type: "blur", position: { x: 250, y: 210 }, label: "Existing" }] },
        }) as ToolCallResult
        expect(seed.isError ?? false).toBe(false)
        const existing = `node-${(seed.structuredContent!.results as Array<{ id: string }>)[0].id}`
        await settle("existing node laid out", () => elementExists(existing) && getRect(existing).height > 0)

        const obstructions = [pill, "titlebar", "titlebar-tools-pill", "titlebar-meta-pill", "action-bar", existing]
        const assertPlacement = async (id: string) => {
            const nodeId = `node-${id}`
            await settle("node body laid out", () => elementExists(nodeId) && getRect(nodeId).height > 0)
            const node = getRect(nodeId)
            expect(obstructions.filter(other => intersects(node, getRect(other)))).toEqual([])
            expectElement(nodeId).toBeVisible()
            expectElement(nodeId).toBeInsideOf("node-graph")
            obstructions.push(nodeId)
        }

        const script = await request("tools/call", {
            name: "run_script",
            arguments: { source: 'return board.add("noise", { name: "Stamp noise" }).id' },
        }) as ToolCallResult
        expect(script.isError ?? false).toBe(false)
        await assertPlacement(script.structuredContent!.value as string)

        const agent = await request("tools/call", {
            name: "graph_action",
            arguments: { actions: [{ action: "addNode", type: "blur", label: "Agent blur" }] },
        }) as ToolCallResult
        expect(agent.isError ?? false).toBe(false)
        await assertPlacement((agent.structuredContent!.results as Array<{ id: string }>)[0].id)

        const scriptPic = await request("tools/call", {
            name: "run_script",
            arguments: { source: 'return board.addPicture({ size: 1, rgba: new Uint8Array([255, 0, 0, 255]) }).id' },
        }) as ToolCallResult
        expect(scriptPic.isError ?? false).toBe(false)
        await assertPlacement(scriptPic.structuredContent!.value as string)

        const png = magerie.imaging!.encodeStraightRGBA8(new Uint8Array([0, 255, 0, 255]), 1, 1, "png")
        if ("error" in png) throw new Error(png.error)
        const filePath = magerie.fs.join(magerie.fs.tempDir, "automatic-placement.png")
        expect(magerie.fs.writeFileBuffer(filePath, png.bytes).ok).toBe(true)
        const imported = await request("tools/call", {
            name: "import_images",
            arguments: { images: [{ filePath, label: "Imported picture" }] },
        }) as ToolCallResult
        expect(imported.isError ?? false).toBe(false)
        await assertPlacement((imported.structuredContent!.results as Array<{ nodeId: string }>)[0].nodeId)
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toEqual([])
    })
})

// An agent answering a voice note puts its result beside the node the note
// named, labelled, so the person sees before and after side by side.
// `magerie import <file> --beside <node> --label <words>`.
describe("an import beside a named node", () => {
    afterEach(async () => {
        await flushTimers()
        stopMCPTransport()
    })

    test("lands right of it, top-aligned, labelled; a second one goes clear of both; an unknown name is refused", async () => {
        mountProductionApp({
            windowSize: { width: 1280, height: 800 },
            settings: {
                agentServerEnabled: true, registerWithClaudeCode: false, registerWithCodex: false,
                mcpServerPort: TEST_PORTS.visibleNodePlacement,
            },
        })
        const server = _activeMCPServerForTests()!
        let requestId = 0
        async function call(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
            const response = await server.handleMessage({ jsonrpc: "2.0", id: ++requestId, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse
            return response.result as ToolCallResult
        }
        await server.handleMessage({ jsonrpc: "2.0", id: ++requestId, method: "initialize", params: {} } as JSONRPCRequest)
        const png = magerie.imaging!.encodeStraightRGBA8(new Uint8Array(64 * 64 * 4).fill(200), 64, 64, "png")
        if ("error" in png) throw new Error(png.error)
        const filePath = magerie.fs.join(magerie.fs.tempDir, "import-beside.png")
        expect(magerie.fs.writeFileBuffer(filePath, png.bytes).ok).toBe(true)

        const before = await call("import_images", { images: [{ filePath, label: "Flowers", position: { x: 200, y: 200 } }] })
        expect(before.isError ?? false).toBe(false)
        const beforeId = `node-${(before.structuredContent!.results as Array<{ nodeId: string }>)[0].nodeId}`
        await settle("before laid out", () => elementExists(beforeId) && getRect(beforeId).height > 0)

        const placed: string[] = [beforeId]
        for (const label of ["Flowers: brighter", "Flowers: warmer"]) {
            // By label, in any case.
            const after = await call("import_images", { images: [{ filePath, label, beside: "flowers" }] })
            expect(after.isError ?? false).toBe(false)
            const id = `node-${(after.structuredContent!.results as Array<{ nodeId: string }>)[0].nodeId}`
            await settle(`${label} laid out`, () => elementExists(id) && getRect(id).height > 0)
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("node-graph")
            for (const other of placed) expect(intersects(getRect(id), getRect(other))).toBe(false)
            expect(getRect(id).x).toBeGreaterThan(getRect(beforeId).x + getRect(beforeId).width)
            placed.push(id)
        }
        // The first sits level with it, the after to its before.
        expect(Math.abs(getRect(placed[1]).y - getRect(beforeId).y)).toBeLessThan(2)

        const unknown = await call("import_images", { images: [{ filePath, beside: "Rocks" }] })
        expect(unknown.isError).toBe(true)
        expect(JSON.stringify(unknown.content)).toContain('no node named \\"Rocks\\"')
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toEqual([])
    })
})

describe("full node bounds in a placement area", () => {
    test("finds a narrow exact fit beside an obstruction on a panned board", () => {
        const view = { x: -192, y: -120, width: 400, height: 300 }
        const panel = { x: 20, y: -120, width: 188, height: 300 }
        const node = { x: 1000, y: 1000, width: 200, height: 300 }
        expect(visibleFreeSpot(node, [panel], view)).toEqual({ x: -192, y: -120 })
        expect(visibleFreeSpot({ ...node, width: 201 }, [panel], view)).toBe(null)
    })
})
