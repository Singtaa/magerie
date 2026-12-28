// Headless Magerie, slice 2 (docs/design/headless.md): picture_board, a PNG
// of the board itself. Framing moves the view for a moment, so it runs only
// headless; the windowed app takes viewport alone and is refused the rest
// (a read must not change what the person sees).
//
// The board here is a stand-in with the real board's testID: one red node
// far outside the view, drawn wherever the bridge's view puts it, through
// React state on the next frame, so a picture taken before the moved view
// has rendered shows no red. The capture itself is the real native readback.

import React, { useState } from "react"
import { View } from "../src/components"
import { describe, test, expect, beforeEach, mountTestHarness, settle, readTexture } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import type { Graph } from "../src/graph-model"
import type { GraphCommandBridge } from "../src/node-graph"
import { base64Decode } from "../src/document"

const BOARD = { width: 400, height: 300 }
const NODE = { id: "far", x: 1000, y: 1000, width: 100, height: 100 }
const HOME = { x: 0, y: 0, scale: 1 }

type ViewState = { x: number; y: number; scale: number }
let view: ViewState = HOME
let setRendered: ((v: ViewState) => void) | null = null
let calls: string[] = []

function StandInBoard() {
    const [v, set] = useState<ViewState>(view)
    setRendered = set
    return (
        <View testID="node-graph" style={{ position: "absolute", left: 0, top: 0, width: BOARD.width, height: BOARD.height, backgroundColor: "#000000", overflow: "hidden" }}>
            <View style={{ position: "absolute", left: v.x + NODE.x * v.scale, top: v.y + NODE.y * v.scale, width: NODE.width * v.scale, height: NODE.height * v.scale, backgroundColor: "#ff0000" }} />
        </View>
    )
}

/** The view moves at once; the board draws it on the next frame, as the
 *  real board renders its zoom-dependent detail after a commit. */
function moveView(v: ViewState) {
    view = v
    requestAnimationFrame(() => setRendered?.(v))
}

const bridge = {
    getViewport: () => ({ ...view, ...BOARD }),
    setViewport: (v: ViewState) => { calls.push("setViewport"); moveView(v) },
    // useViewport's fit, padding 50.
    frameBounds: (b: { minX: number; minY: number; maxX: number; maxY: number }) => {
        calls.push("frameBounds")
        const w = b.maxX - b.minX + 100, h = b.maxY - b.minY + 100
        const scale = Math.min(BOARD.width / w, BOARD.height / h)
        moveView({ x: BOARD.width / 2 - ((b.minX + b.maxX) / 2) * scale, y: BOARD.height / 2 - ((b.minY + b.maxY) / 2) * scale, scale })
    },
} as unknown as GraphCommandBridge

const graph = { nodes: [{ ...NODE, type: "noise", params: {} }], connections: [] } as unknown as Graph

function makeRefs(headless: boolean): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "Main Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        isHeadless: () => headless,
        setBoardChromeHidden: (hidden) => { calls.push(`chrome ${hidden ? "hidden" : "shown"}`); return !hidden },
    }
}

type Picture = { isError?: boolean; text: string; facts?: Record<string, unknown>; pixels?: ReturnType<typeof readTexture> }

async function pictureBoard(headless: boolean, args: Record<string, unknown>): Promise<Picture> {
    const server = createMCPServer(createMCPContext(makeRefs(headless)))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const call: JSONRPCRequest = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "picture_board", arguments: args } }
    const res = (await server.handleMessage(call)) as JSONRPCResponse
    const result = res.result as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }>; structuredContent?: Record<string, unknown> }
    const text = result.content[0]?.text ?? ""
    const image = result.content.find(c => c.type === "image")?.data
    if (!image) return { isError: result.isError, text, facts: result.structuredContent }
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu is missing")
    const bytes = base64Decode(image)
    const decoded = bytes ? gpu.loadImageFromBytes(bytes) : undefined
    if (!decoded) throw new Error("picture_board returned an image that does not decode")
    try {
        return { isError: result.isError, text, facts: result.structuredContent, pixels: readTexture(decoded.textureId) }
    } finally {
        gpu.releaseTexture(decoded.textureId)
    }
}

function isRed(p: { r: number; g: number; b: number }): boolean {
    return p.r > 200 && p.g < 40 && p.b < 40
}

describe("picture_board", () => {
    beforeEach(async () => {
        view = HOME
        calls = []
        mountTestHarness(<StandInBoard />)
        await settle("the stand-in board mounted", () => magerie.findElementByTestId("node-graph") !== null)
    })

    test("headless, every node is framed for the picture, and the view and chrome come back", async () => {
        const r = await pictureBoard(true, {})
        expect(r.isError ?? false).toBe(false)
        expect(r.facts?.framing).toBe("all")
        expect(r.facts?.nodes).toBe(1)
        const px = r.pixels!
        // The node, far outside the view it started in, fills the middle.
        const mid = px.at(Math.floor(px.width / 2), Math.floor(px.height / 2))
        expect(isRed(mid) ? "red" : `rgb(${mid.r}, ${mid.g}, ${mid.b})`).toBe("red")
        expect(view).toEqual(HOME)
        expect(calls).toEqual(["chrome hidden", "frameBounds", "setViewport", "chrome shown"])
    })

    test("the board only, its longest edge at most the size asked for, never upscaled", async () => {
        const dpr = magerie.getDevicePixelRatio?.() ?? 1
        const full = await pictureBoard(true, { viewport: true })
        // 1024 is more than the board's own pixels: they come as they are.
        expect(full.facts?.width).toBe(Math.round(BOARD.width * dpr))
        expect(full.facts?.height).toBe(Math.round(BOARD.height * dpr))
        const small = await pictureBoard(true, { viewport: true, size: 200 })
        expect(small.facts?.width).toBe(200)
        expect(small.facts?.height).toBe(150)
        // The view as it stood: the node is outside it, the board black.
        const p = small.pixels!.at(100, 75)
        expect(p.r + p.g + p.b).toBeLessThan(30)
        expect(calls).toEqual([])
    })

    test("the windowed app is refused framing, with a hint naming viewport, and its view never moves", async () => {
        const r = await pictureBoard(false, {})
        expect(r.isError).toBe(true)
        expect(r.text).toContain("viewport: true")
        const nodes = await pictureBoard(false, { nodeIds: ["far"] })
        expect(nodes.isError).toBe(true)
        expect(calls).toEqual([])
        expect(view).toEqual(HOME)
        // Liveness: the windowed app takes the view as it is.
        const shown = await pictureBoard(false, { viewport: true })
        expect(shown.isError ?? false).toBe(false)
        expect(shown.facts?.framing).toBe("viewport")
    })

    test("an unknown node is named, and nothing moves", async () => {
        const r = await pictureBoard(true, { nodeIds: ["far", "nope"] })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("nope")
        expect(calls).toEqual([])
    })
})
