// What an agent reads right after a stroke is what the board shows: its own
// stroke, a person's, then its own again. An agent that reads the picture
// from before a stroke draws the wrong conclusion about what changed. Read
// through the MCP server's `picture` tool on the painted Image, a Blur wired
// after it and a Frame showing it, with the board still and playing. Each
// call is a pass of its own, as the app serves calls sent one after the
// other, and a "still working" refusal is followed by `wait`, as it asks.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach, getRect, settle } from "./framework"
import { pressKey, click, pointerSequence } from "./framework/utils"
import { releaseBoard } from "./graph-content-area-harness"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { strokeAcross, readSaved, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { createGraphNode } from "../src/node-graph"
import { deferStrokeEndUpdate } from "../src/node-graph/testing"
import type { Graph, GraphNode } from "../src/graph-model"
import { isGPUAvailable } from "../src/pipeline"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"

interface Agent {
    /** One call, answered at once; a refused call throws its message. */
    call: (name: string, args: Record<string, unknown>) => void
    /** The `wait` tool, to its answer. */
    wait: () => Promise<void>
}

/** The MCP server an agent talks to, over this board. */
function agentOn(board: PipelineBoardApi): Agent {
    const refs = {
        getGraph: () => board.graph(),
        getDocumentName: () => "board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: board.dispatch,
        getBridge: () => board.bridge(),
        pipeline: createMCPPipelineRefs(board.pipe.engine, (n, p) => board.pipe.getNodeOutput(n, p), () => { board.pipe.execute() }),
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    } as MCPAppRefs
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const send = (name: string, args: Record<string, unknown>) =>
        server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest)
    const answered = (name: string, response: unknown): void => {
        const r = (response as JSONRPCResponse).result as { isError?: boolean; content: Array<{ type: string; text?: string }> }
        if (r.isError) throw new Error(`${name}: ${r.content[0]?.text}`)
    }
    return {
        call: (name, args) => answered(name, send(name, args)),
        wait: async () => {
            let answer: unknown = null
            void Promise.resolve(send("wait", { timeoutSeconds: 3 })).then(a => { answer = a })
            await settle("the wait tool's answer", () => { advanceFrames(1); return answer !== null }, { pump: "frames" })
            answered("wait", answer)
        },
    }
}

/** A painted Image, a Blur wired after it, and a Frame showing it. */
function board(): Graph {
    const made = createGraphNode({ type: "image", id: "img", x: 80, y: 80 })
    const image = { ...made, width: 400, height: 400 } as GraphNode
    const blur = createGraphNode({ type: "blur", id: "blur", x: 1000, y: 80, params: { radius: 2 } })
    const frame: GraphNode = {
        id: "vf1", type: "vectorFrame", x: 560, y: 80, width: 400, height: 400, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 400, clipContents: true },
    }
    return {
        nodes: [image, blur, frame],
        connections: [{ id: "c1", fromNodeId: "img", fromPortId: "out-image", toNodeId: "blur", toPortId: "in-image" }],
        annotations: { strokes: [], paths: [], images: [{ id: "i1", frameId: "vf1", x: 560, y: 80, width: 400, height: 400, source: { kind: "node", nodeId: "img" } }] },
    }
}

type Ink = "red" | "green" | "blue"
const HEX: Record<Ink, string> = { red: "#ff0000", green: "#00ff00", blue: "#0000ff" } // eslint-disable-line magerie/no-raw-hex-colors -- the inks the test reads back

type Pixels = Awaited<ReturnType<typeof readSaved>>["pixels"]

function inkAt(pixels: Pixels, u: number, v: number): Ink | "none" {
    const p = pixels.at(Math.round(pixels.width * u), Math.round(pixels.height * v))
    if (p.r > p.g + 60 && p.r > p.b + 60) return "red"
    if (p.g > p.r + 60 && p.g > p.b + 60) return "green"
    if (p.b > p.r + 60 && p.b > p.g + 60) return "blue"
    return "none"
}

async function mountedBoard(): Promise<Agent & { api: PipelineBoardApi }> {
    let api: PipelineBoardApi | null = null
    mountTestHarness(<PipelineBoard graph={board()} showOutputs onReady={(a) => { api = a }} />)
    advanceFrames(2)
    await caughtUp(api!, "blur")
    return { api: api!, ...agentOn(api!) }
}

// A person's stroke on the Image at 0.4 of its height, in parts, so a read
// can come between them. `flush: "none"` on the lift: no pass runs after it.
type Pen = { pressure?: number; tiltX?: number }

function moveOn(from: number, to: number, pen: Pen): void {
    const r = getRect("node-img")
    for (let u = from; u <= to; u += 0.02) pointerSequence([{ type: "move", x: r.x + r.width * u, y: r.y + r.height * 0.4, ...pen }])
}

function drawTo(from: number, to: number, pen: Pen): void {
    const r = getRect("node-img")
    pointerSequence([{ type: "down", x: r.x + r.width * from, y: r.y + r.height * 0.4, ...pen }])
    moveOn(from, to, pen)
}

function lift(at: number, pen: Pen): void {
    const r = getRect("node-img")
    pointerSequence([{ type: "up", x: r.x + r.width * at, y: r.y + r.height * 0.4, ...pen }], { flush: "none" })
}

const READERS = ["img", "blur", "vf1"]

describeIf(isGPUAvailable(), "an agent reads the picture as it is after each stroke, its own or a person's", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    for (const playing of [false, true]) {
        test(playing ? "while the board plays" : "with the board still", async () => {
            const { api, call, wait } = await mountedBoard()
            const dir = saveFolder("picture-after-paint")
            let shot = 0

            /** The inks each reader's picture has at the strokes' heights. */
            const read = async (heights: number[]): Promise<Record<string, string[]>> => {
                const files: Array<readonly [string, string]> = []
                for (const nodeId of READERS) {
                    const filePath = magerie.fs.join(dir, `${nodeId}-${shot++}.png`)
                    advanceFrames(1)
                    try {
                        call("picture", { nodeId, filePath })
                    } catch (e) {
                        if (!String(e).includes("Call wait, then ask again.")) throw e
                        await wait()
                        call("picture", { nodeId, filePath })
                    }
                    files.push([nodeId, filePath])
                }
                const out: Record<string, string[]> = {}
                for (const [nodeId, filePath] of files) {
                    const { pixels } = await readSaved(filePath)
                    out[nodeId] = heights.map(v => inkAt(pixels, 0.5, v))
                }
                return out
            }
            const all = (inks: string[]) => Object.fromEntries(READERS.map(id => [id, inks]))
            const agentPaints = (ink: Ink, v: number) => {
                const { texW, texH } = api.bridge()!.getPaintTarget("img")!
                call("paint", {
                    nodeId: "img", tool: "brush", color: HEX[ink], size: texW * 0.08, thumbnailSize: 0,
                    strokes: [{ points: [{ x: texW * 0.2, y: texH * v }, { x: texW * 0.8, y: texH * v }] }],
                })
            }

            try {
                if (playing) {
                    api.pipe.play()
                    advanceFrames(3)
                }
                const heights = [0.2, 0.4, 0.6, 0.8]
                expect(await read(heights)).toEqual(all(["none", "none", "none", "none"]))

                agentPaints("green", 0.2)
                expect(await read(heights)).toEqual(all(["green", "none", "none", "none"]))

                click("node-img")
                pressKey("b", "KeyB")
                strokeAcross("img", 0.4)
                expect(await read(heights)).toEqual(all(["green", "red", "none", "none"]))

                agentPaints("blue", 0.6)
                expect(await read(heights)).toEqual(all(["green", "red", "blue", "none"]))

                agentPaints("green", 0.8)
                expect(await read(heights)).toEqual(all(["green", "red", "blue", "green"]))
                expect(api.pipe.isPlaying).toBe(playing)
            } finally {
                if (playing) api.pipe.pause()
                removeFolder(dir)
            }
        })
    }

    for (const by of ["an agent's stroke", "a pen's stroke", "a mouse's stroke, its tail still settling"] as const) {
        test(`a read in the very pass ${by} ends has the stroke, and its updates run once`, async () => {
            const { api, call } = await mountedBoard()
            const dir = saveFolder("picture-same-pass")
            const filePath = magerie.fs.join(dir, "img.png")
            let ran = 0
            try {
                click("node-img")
                pressKey("b", "KeyB")
                call("picture", { nodeId: "img", filePath })
                expect(inkAt((await readSaved(filePath)).pixels, 0.5, 0.4)).toBe("none")

                if (by === "an agent's stroke") {
                    const { texW, texH } = api.bridge()!.getPaintTarget("img")!
                    call("paint", {
                        nodeId: "img", tool: "brush", color: HEX.red, size: texW * 0.08, thumbnailSize: 0,
                        strokes: [{ points: [{ x: texW * 0.2, y: texH * 0.4 }, { x: texW * 0.8, y: texH * 0.4 }] }],
                    })
                } else {
                    const pen = by === "a pen's stroke" ? { pressure: 1, tiltX: 0.0001 } : {}
                    drawTo(0.2, 0.8, pen)
                    lift(0.8, pen)
                }
                // Rides the stroke's own batch, so it counts that batch's runs.
                deferStrokeEndUpdate(() => { ran++ })
                call("picture", { nodeId: "img", filePath })
                expect(ran).toBe(1)
                expect(inkAt((await readSaved(filePath)).pixels, 0.5, 0.4)).toBe("red")

                // The timer's turn, had it been left.
                magerie.forceRender()
                advanceFrames(5)
                expect(ran).toBe(1)
            } finally {
                removeFolder(dir)
            }
        })
    }

    for (const hand of ["a slow mouse stroke", "a mouse stroke that comes in one pass"] as const) {
        test(`a read right after ${hand} is the picture that stays`, async () => {
            const { call, wait } = await mountedBoard()
            const dir = saveFolder("picture-stays")
            const filePath = magerie.fs.join(dir, "img.png")
            const read = async () => {
                call("picture", { nodeId: "img", filePath })
                return (await readSaved(filePath)).pixels
            }
            try {
                click("node-img")
                pressKey("b", "KeyB")
                if (hand === "a slow mouse stroke") {
                    drawTo(0.2, 0.8, {})
                    lift(0.8, {})
                } else {
                    const r = getRect("node-img")
                    const y = r.y + r.height * 0.4
                    const events = [{ type: "down" as const, x: r.x + r.width * 0.2, y }]
                    const rest = Array.from({ length: 12 }, (_, i) => ({ type: "move" as const, x: r.x + r.width * (0.2 + 0.05 * (i + 1)), y }))
                    pointerSequence([...events, ...rest, { type: "up", x: r.x + r.width * 0.8, y }], { flush: "none" })
                }
                const first = await read()
                expect(inkAt(first, 0.5, 0.4)).toBe("red")
                advanceFrames(30)
                await wait()
                const last = await read()
                const changed: number[] = []
                for (let i = 0; i <= 100; i++) {
                    const [a, b] = [first, last].map(p => p.at(Math.round((p.width - 1) * i / 100), Math.round(p.height * 0.4)))
                    if (a.r !== b.r || a.g !== b.g || a.b !== b.b) changed.push(i)
                }
                expect(changed).toEqual([])
            } finally {
                removeFolder(dir)
            }
        })
    }

    test("a read in the middle of a person's stroke leaves the stroke alone", async () => {
        const { api, call } = await mountedBoard()
        const dir = saveFolder("picture-mid-stroke")
        const filePath = magerie.fs.join(dir, "img.png")
        const pen = { pressure: 1, tiltX: 0.0001 }
        try {
            click("node-img")
            pressKey("b", "KeyB")
            drawTo(0.2, 0.4, pen)
            expect(api.bridge()!.isStroking()).toBe(true)
            call("picture", { nodeId: "img", filePath })
            expect(api.bridge()!.isStroking()).toBe(true)
            moveOn(0.4, 0.8, pen)
            lift(0.8, pen)
            call("picture", { nodeId: "img", filePath })
            const { pixels } = await readSaved(filePath)
            // One stroke, whole: before the read, over it and after it.
            expect([0.3, 0.4, 0.5, 0.7].map(u => inkAt(pixels, u, 0.4))).toEqual(["red", "red", "red", "red"])
        } finally {
            removeFolder(dir)
        }
    })
})
