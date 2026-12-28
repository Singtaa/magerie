// Own-steps undo on the real App (docs/design/agent-sign-and-own-undo.md): the
// person's Cmd+Z takes back their own newest step and skips the agent's, the
// agent's undo_redo skips the person's, and a step the other built on is
// refused with a note and moves nothing. The agent's calls go through the
// App's own running server, as an agent's request reaches it; the person's
// steps are keys and clicks.

import { describe, test, expect, afterEach, flushAll, settle, pressKey, primaryModifier, getText, elementExists, wallSleep, click, type, pixelAt, getElement } from "./framework"
import { mountProductionApp, addNoiseNode } from "./test-helpers"
import { paintStrokeOnNode } from "./node-graph-utils"
import { TEST_PORTS } from "./ports"
import { stopMCPTransport } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPServer, ToolCallResult } from "../src/mcp"
import { _activeMCPServerForTests, _setAgentAccessDirForTests, _setAgentSignLingerForTests, _clearOwnStepNoteForTests } from "../src/mcp/testing"

interface BoardNode { id: string; type: string; params?: Record<string, unknown> }

let id = 1
let server: MCPServer | null = null

function mount(): void {
    _setAgentAccessDirForTests(magerie.fs.join(magerie.fs.tempDir, `own-steps-undo-${Date.now()}`, ".magerie"))
    _setAgentSignLingerForTests(50)
    mountProductionApp({ settings: { agentServerEnabled: true, registerWithClaudeCode: false, registerWithCodex: false, mcpServerPort: TEST_PORTS.ownSteps } })
    server = _activeMCPServerForTests()
    expect(server !== null).toBe(true)
    server!.handleMessage({ jsonrpc: "2.0", id: id++, method: "initialize", params: {} } as JSONRPCRequest)
}

async function agent(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const res = (await server!.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest)) as JSONRPCResponse
    flushAll()
    return res.result as ToolCallResult
}

const text = (r: ToolCallResult) => r.content.map(c => c.type === "text" ? c.text : "").join("")

async function nodes(): Promise<BoardNode[]> {
    const res = (await server!.handleMessage({ jsonrpc: "2.0", id: id++, method: "resources/read", params: { uri: "magerie://window/main/graph" } } as JSONRPCRequest)) as JSONRPCResponse
    const body = (res.result as { contents: Array<{ text?: string }> }).contents[0]?.text ?? "{}"
    return (JSON.parse(body) as { nodes?: BoardNode[] }).nodes ?? []
}

async function ids(): Promise<string[]> {
    return (await nodes()).map(n => n.id).sort()
}

/** An Image node through the Omni menu, as a person adds one; its id. */
async function personAddsImage(): Promise<string> {
    const before = new Set(await ids())
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
    await settle("the omni menu", () => elementExists("omni-search"))
    type("omni-search", "image")
    await settle("the image row", () => elementExists("omni-item-image"))
    expect(click("omni-item-image")).toBe(true)
    let added: string[] = []
    await settle("the image node", async () => (added = (await ids()).filter(n => !before.has(n))).length === 1)
    return added[0]
}

type RGB = { r: number; g: number; b: number }
const sameRGB = (a: RGB, b: RGB) => a.r === b.r && a.g === b.g && a.b === b.b
/** The live stroke and its committed replay draw a few levels apart. */
const nearRGB = (a: RGB, b: RGB) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b)) <= 12

async function agentAddsBlur(): Promise<string> {
    const before = new Set(await ids())
    // Far off, so it never covers a node the person works on.
    const r = await agent("graph_action", { actions: [{ action: "addNode", type: "blur", position: { x: 4000, y: 4000 } }] })
    expect(r.isError ?? false).toBe(false)
    const added = (await ids()).filter(n => !before.has(n))
    expect(added.length).toBe(1)
    return added[0]
}

function cmdZ(shift = false): void {
    magerie.setFocusByTestId("node-graph")
    pressKey("z", "KeyZ", primaryModifier() | (shift ? magerie.Modifier.Shift : 0))
    flushAll()
}

describe("own-steps undo: each side's undo takes back its own steps", () => {
    afterEach(async () => {
        // The sign's linger timer goes before the test ends.
        await wallSleep(120)
        flushAll()
        _clearOwnStepNoteForTests()
        stopMCPTransport()
        _setAgentAccessDirForTests(null)
        _setAgentSignLingerForTests(null)
        server = null
    })

    test("the person's Cmd+Z skips the agent's newer step; Cmd+Shift+Z brings it back", async () => {
        mount()
        const mine = await addNoiseNode()
        const theirs = await agentAddsBlur()
        expect(await ids()).toEqual([mine, theirs].sort())
        cmdZ()
        await settle("the person's node goes", async () => !(await ids()).includes(mine))
        expect(await ids()).toEqual([theirs])
        cmdZ(true)
        await settle("the person's node comes back", async () => (await ids()).includes(mine))
        expect(await ids()).toEqual([mine, theirs].sort())
    })

    test("a step the agent built on is refused: nothing moves, the note says why", async () => {
        mount()
        const mine = await addNoiseNode()
        const r = await agent("graph_action", { actions: [{ action: "setParams", nodeId: mine, params: { scale: 9 } }] })
        expect(r.isError ?? false).toBe(false)
        const scale = (await nodes()).find(n => n.id === mine)?.params?.scale
        expect(scale).toBe(9)
        cmdZ()
        await settle("the note", () => elementExists("titlebar-agent-sign-label") && getText("titlebar-agent-sign-label").startsWith("Can't undo"))
        expect(getText("titlebar-agent-sign-label").includes("your agent changed that node after it")).toBe(true)
        expect(await ids()).toEqual([mine])
        expect((await nodes()).find(n => n.id === mine)?.params?.scale).toBe(9)
    })

    test("the agent's undo_redo skips the person's newer step", async () => {
        mount()
        const theirs = await agentAddsBlur()
        const mine = await addNoiseNode()
        const r = await agent("undo_redo", { direction: "undo" })
        expect(r.isError ?? false).toBe(false)
        expect(text(r).includes("Add Blur")).toBe(true)
        expect(await ids()).toEqual([mine])
        const back = await agent("undo_redo", { direction: "redo" })
        expect(back.isError ?? false).toBe(false)
        expect(await ids()).toEqual([mine, theirs].sort())
    })

    test("the person's stroke under the agent's newer step: Cmd+Z takes the stroke back, the agent's node stays", async () => {
        mount()
        const img = await personAddsImage()
        // The paint group's face is the brush.
        await settle("the brush tool", () => elementExists("titlebar-tool-group-paint"))
        expect(click("titlebar-tool-group-paint")).toBe(true)
        flushAll()
        const r = getElement(`node-${img}`).getScreenRect()
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2
        const bare = pixelAt(cx, cy)
        paintStrokeOnNode(img, 120, 0)
        await settle("the stroke", () => !sameRGB(pixelAt(cx, cy), bare), { pump: "frames" })
        await wallSleep(200)
        const painted = pixelAt(cx, cy)
        const theirs = await agentAddsBlur()
        cmdZ()
        // An empty Image draws a placeholder until its first stroke, so the
        // check is that the stroke's own pixel goes, not that the start returns.
        await settle("the stroke goes", () => !nearRGB(pixelAt(cx, cy), painted), { pump: "frames" })
        const undone = pixelAt(cx, cy)
        expect(await ids()).toEqual([img, theirs].sort())
        cmdZ(true)
        await settle("the stroke comes back", () => nearRGB(pixelAt(cx, cy), painted) && !nearRGB(pixelAt(cx, cy), undone), { pump: "frames" })
        expect(await ids()).toEqual([img, theirs].sort())
    })

    test("the agent's undo of a step the person built on is refused and names why", async () => {
        mount()
        const theirs = await agentAddsBlur()
        // The person deletes the agent's node: a step on it.
        magerie.setFocusByTestId("node-graph")
        pressKey("a", "KeyA", primaryModifier())
        flushAll()
        pressKey("Backspace", "Backspace")
        flushAll()
        await settle("the person's delete", async () => !(await ids()).includes(theirs))
        const r = await agent("undo_redo", { direction: "undo" })
        expect(r.isError).toBe(true)
        expect(text(r).includes("the person changed that node after it")).toBe(true)
        expect(await ids()).toEqual([])
    })
})

describe("own-steps undo: no agent, no change", () => {
    test("with no agent ever on the board, Cmd+Z and Cmd+Shift+Z walk the history as always", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        const first = await addNoiseNode()
        const second = await addNoiseNode()
        expect(first !== second).toBe(true)
        expect(elementExists(`node-${first}`) && elementExists(`node-${second}`)).toBe(true)
        cmdZ()
        await settle("the newest node goes", () => !elementExists(`node-${second}`))
        expect(elementExists(`node-${first}`)).toBe(true)
        cmdZ()
        await settle("the first node goes", () => !elementExists(`node-${first}`))
        cmdZ(true)
        await settle("the first node comes back", () => elementExists(`node-${first}`))
        expect(elementExists(`node-${second}`)).toBe(false)
        cmdZ(true)
        await settle("the second node comes back", () => elementExists(`node-${second}`))
    })
})
