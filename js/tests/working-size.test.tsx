// The graph's Working Size (js/src/pipeline/workingSize.ts): one switch makes
// every picture on the board at a share of its size. The native scheduler
// multiplies each resolved output size by it (Pipeline.cpp PrepareDispatch),
// so generators (native Noise, JS Pattern) draw smaller and filters follow
// their input; the scale keys every cache entry, so going back finds the
// pictures still cached. Exports render at Full (atFullSize), and the switch
// is saved with the document (app/useWorkingSize.ts).

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, scratchFolder, removeScratchFolder, readTexture } from "./framework"
import { NativePipelineEngine, atFullSize, parseWorkingScale } from "../src/pipeline"
import type { WorkingScale } from "../src/pipeline"
import { createMCPContext, createMCPPipelineRefs, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { useWorkingSize } from "../src/app"
import type { DocumentHandle, DocumentWorkspace } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { drawSize } from "../src/nodes/_drawSize"
import { createGraphNode } from "../src/node-graph"
import type { Connection } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"

function execNode(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type, alignWithParam: p.alignWithParam })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function wire(from: string, to: string): Connection {
    return { id: `${from}->${to}`, fromNodeId: from, fromPortId: `${from}-out-image`, toNodeId: to, toPortId: `${to}-in-image` }
}

function sizeOf(engine: NativePipelineEngine, nodeId: string): string {
    const out = engine.getNodeOutput(nodeId, "out-image")
    if (!out || out.type !== "image") throw new Error(`no image on ${nodeId}`)
    return `${out.handle.width}x${out.handle.height}`
}

/** Mean of the red channel, sampled on a 16-step grid. */
function meanRed(engine: NativePipelineEngine, nodeId: string): number {
    const out = engine.getNodeOutput(nodeId, "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`no GPU image on ${nodeId}`)
    const picture = readTexture(out.handle.textureId)
    let sum = 0
    for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
            sum += picture.at(Math.floor((x + 0.5) * picture.width / 16), Math.floor((y + 0.5) * picture.height / 16)).r
        }
    }
    return sum / 256
}

/** Noise (native executor) at 256, Blur after it, Pattern (JS executor) at 256. */
function mapEngine(): NativePipelineEngine {
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    engine.setGraph([
        execNode("noise", "noise", { type: "simplex", scale: 4, seed: 3, width: 256, height: 256 }),
        execNode("blur", "blur", { radius: 2 }),
        execNode("pattern", "pattern", { width: 256, height: 128 }),
    ], [wire("noise", "blur")])
    return engine
}

describe("Working Size: the scheduler makes every picture at a share of its size", () => {
    test("Quarter: the native generator, the filter after it and a JS generator all draw a quarter", async () => {
        const engine = mapEngine()
        try {
            await engine.execute()
            expect(sizeOf(engine, "noise")).toBe("256x256")
            expect(sizeOf(engine, "blur")).toBe("256x256")
            expect(sizeOf(engine, "pattern")).toBe("256x128")

            engine.setWorkingScale(0.25)
            expect(engine.getWorkingScale()).toBe(0.25)
            await engine.execute()
            expect(sizeOf(engine, "noise")).toBe("64x64")
            expect(sizeOf(engine, "blur")).toBe("64x64")
            expect(sizeOf(engine, "pattern")).toBe("64x32")
        } finally {
            engine.dispose()
        }
    })

    test("the picture at Half is the same picture, only smaller", async () => {
        const engine = mapEngine()
        try {
            await engine.execute()
            const full = meanRed(engine, "noise")
            engine.setWorkingScale(0.5)
            await engine.execute()
            expect(sizeOf(engine, "noise")).toBe("128x128")
            expect(Math.abs(meanRed(engine, "noise") - full)).toBeLessThan(8)
        } finally {
            engine.dispose()
        }
    })

    test("back to Full is a cache hit: the Full pictures were kept", async () => {
        const engine = mapEngine()
        try {
            await engine.execute()
            const fullTexture = (engine.getNodeOutput("noise", "out-image") as { handle: { textureId: string } }).handle.textureId
            engine.setWorkingScale(0.25)
            await engine.execute()
            engine.setWorkingScale(1)
            await engine.execute()
            expect(sizeOf(engine, "noise")).toBe("256x256")
            expect((engine.getNodeOutput("noise", "out-image") as { handle: { textureId: string } }).handle.textureId).toBe(fullTexture)
        } finally {
            engine.dispose()
        }
    })

    test("an Auto generator follows the document's size times the Working Size", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setGraph([execNode("g", "gradient", { width: null, height: null })], [])
            engine.setWorkingScale(0.125)
            await engine.execute()
            expect(sizeOf(engine, "g")).toBe("128x128")
        } finally {
            engine.dispose()
        }
    })

    test("a generator's own size is read by the node, times the Working Size (a subgraph interior gets none pushed)", () => {
        const scheduler = { outputSize: { width: 1024, height: 1024 }, workingScale: 0.25 }
        expect(drawSize({ width: 40, height: 30 }, scheduler)).toEqual({ width: 10, height: 8 })
        expect(drawSize({ width: null, height: null }, scheduler)).toEqual({ width: 1024, height: 1024 })
        expect(drawSize({ width: 0, height: 30 }, scheduler)).toEqual({ width: 0, height: 8 })
        expect(drawSize({ width: 40, height: 30 }, { outputSize: { width: 64, height: 64 } })).toEqual({ width: 40, height: 30 })
    })

    test("a scale outside (0, 1] is Full; Eighth of 4 px is still 1 px", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setWorkingScale(4)
            expect(engine.getWorkingScale()).toBe(1)
            engine.setWorkingScale(-1)
            expect(engine.getWorkingScale()).toBe(1)
            engine.setGraph([execNode("tiny", "noise", { width: 4, height: 4 })], [])
            engine.setWorkingScale(0.125)
            await engine.execute()
            expect(sizeOf(engine, "tiny")).toBe("1x1")
        } finally {
            engine.dispose()
        }
    })
})

describe("Working Size: exports render at Full", () => {
    test("atFullSize runs the read at Full and puts the board back", async () => {
        const engine = mapEngine()
        try {
            engine.setWorkingScale(0.25)
            await engine.execute()
            expect(sizeOf(engine, "noise")).toBe("64x64")
            const read = atFullSize(engine, () => {
                expect(engine.getWorkingScale()).toBe(1)
                engine.execute()
                return sizeOf(engine, "noise")
            })
            expect(read).toBe("256x256")
            expect(engine.getWorkingScale()).toBe(0.25)
        } finally {
            engine.dispose()
        }
    })

    test("MCP export_image writes the Full picture from a board at Quarter", async () => {
        const engine = mapEngine()
        try {
            engine.setWorkingScale(0.25)
            await engine.execute()
            const written: string[] = []
            const pipeline = createMCPPipelineRefs(engine, (id, port) => engine.getNodeOutput(id, port), () => { engine.execute() })
            pipeline.exportTexture = (textureId) => {
                const size = magerie.gpu?.getTextureSize(textureId)
                written.push(size ? `${size.width}x${size.height}` : "none")
                return true
            }
            const refs: MCPAppRefs = {
                getGraph: () => ({ nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "noise" })], connections: [] }),
                getDocumentName: () => "test.mage",
                getFilePath: () => null,
                getIsDirty: () => false,
                dispatchAction: () => {},
                getBridge: () => null,
                pipeline,
                undo: () => {},
                redo: () => {},
                getCanUndo: () => false,
                getCanRedo: () => false,
            }
            const dir = scratchFolder("working-size")
            magerie.fs.mkdir(dir, true)
            const res = createMCPContext(refs).exportNodeOutput("main", "noise", magerie.fs.join(dir, "map.png"), "png", 90)
            removeScratchFolder(dir)
            expect(res.success).toBe(true)
            expect(written).toEqual(["256x256"])
            expect(engine.getWorkingScale()).toBe(0.25)
        } finally {
            engine.dispose()
        }
    })
})

describe("Working Size: the switch is the document's", () => {
    function fakeDocument(workspace: DocumentWorkspace) {
        const doc = { workspace }
        const handle = {
            readOnly: false,
            get document() { return doc },
            updateWorkspace(next: DocumentWorkspace) { doc.workspace = next },
        }
        return { doc, handle: handle as unknown as DocumentHandle }
    }

    test("open reads the saved size into the pipeline; Full saves as no key at all", () => {
        const { doc, handle } = fakeDocument({ workingScale: 0.5 })
        const pushed: number[] = []
        let dirty = 0
        let api: ReturnType<typeof useWorkingSize> | null = null
        function Harness() {
            api = useWorkingSize({ setWorkingScale: (s: number) => { pushed.push(s) } }, { current: handle }, 1, () => { dirty++ })
            return <View />
        }
        mountTestHarness(<Harness />)
        flushAll()
        expect(api!.getWorkingScale()).toBe(0.5)
        expect(pushed[pushed.length - 1]).toBe(0.5)
        expect(dirty).toBe(0)

        api!.setWorkingScale(0.125)
        expect(pushed[pushed.length - 1]).toBe(0.125)
        expect(api!.getWorkingScale()).toBe(0.125)
        expect(doc.workspace.workingScale).toBe(0.125)
        expect(dirty).toBe(1)

        api!.setWorkingScale(1)
        expect("workingScale" in doc.workspace).toBe(false)
    })

    test("a damaged or hand-edited value opens at Full", () => {
        const values: unknown[] = [0.3, "Half", null, undefined, 2, NaN]
        for (const raw of values) expect(parseWorkingScale(raw)).toBe(1)
        const ok: WorkingScale[] = [1, 0.5, 0.25, 0.125]
        for (const s of ok) expect(parseWorkingScale(s)).toBe(s)
    })

    test("the working_size tool sets and reads it by name", () => {
        let scale = 1 as WorkingScale
        const refs: MCPAppRefs = {
            getGraph: () => ({ nodes: [], connections: [] }),
            getDocumentName: () => "test.mage",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
            workingSize: { get: () => scale, set: s => { scale = s } },
        }
        const ctx = createMCPContext(refs)
        expect(ctx.workingSize("main")).toEqual({ success: true, size: "Full" })
        expect(ctx.workingSize("main", "quarter")).toEqual({ success: true, size: "Quarter" })
        expect(scale).toBe(0.25)
        const bad = ctx.workingSize("main", "Tiny")
        expect(bad.success).toBe(false)
        expect(bad.error).toContain("Full, Half, Quarter, Eighth")
        expect(scale).toBe(0.25)
    })

    test("a script sets board.workingSize and reads it back; a failed run puts it back", () => {
        let scale = 1 as WorkingScale
        const refs: MCPAppRefs = {
            getGraph: () => ({ nodes: [], connections: [] }),
            getDocumentName: () => "Board",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
            workingSize: { get: () => scale, set: s => { scale = s } },
        }
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
        let id = 1
        const run = (source: string) => ((server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "run_script", arguments: { source, name: "size.js" } } } as JSONRPCRequest) as JSONRPCResponse)
            .result as { structuredContent: { success: boolean; value?: unknown } }).structuredContent

        const set = run(`board.workingSize = "Quarter"\nreturn board.workingSize`)
        expect(set.success).toBe(true)
        expect(set.value).toBe("Quarter")
        expect(scale).toBe(0.25)

        const failed = run(`board.workingSize = "Eighth"\nthrow new Error("stop")`)
        expect(failed.success).toBe(false)
        expect(scale).toBe(0.25)
    })
})
