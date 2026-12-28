// SVG file drop -> Frame node (#619), driven through the production drop
// path: a real file on disk, magerie.injectFileDrop on the NodeGraph, the
// chunked ingest, and the composite addNodes action that carries the Frame
// node AND its members in one undo entry.
//
// Two placements: a new Frame on the empty board, and members into an
// existing Frame under the drop point. Plus the
// reducer/undo contract for addNodes-with-members and a real-GPU raster of an
// imported document through the Frame executor.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, mountTestHarness, flushAll, fileDrop, settle, wallSleep, assertGPUPixel } from "./framework"
import { NodeGraphWithProviders, getNodeGraphDebugState } from "./node-graph-utils"
import { useGraphActions, computeFrameMembers } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { importSvg } from "../src/vector"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import type { Graph, GraphNode } from "../src/graph-model"

/** A 120x80 document: a red rect filling the left half inside a named layer
 *  group, a blue stroked circle on the right. */
const FIXTURE_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">
  <g id="Layer_1">
    <rect x="0" y="0" width="60" height="80" fill="#ff0000"/>
    <circle cx="90" cy="40" r="25" fill="none" stroke="#0000ff" stroke-width="4"/>
  </g>
</svg>`

let fixtureCounter = 0
function writeFixture(contents = FIXTURE_SVG): string {
    const dir = magerie.fs.tempDir
    const path = magerie.fs.join(dir, `svg-drop-fixture-${Date.now()}-${fixtureCounter++}.svg`)
    const w = magerie.fs.writeFile(path, contents)
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h },
    }
}

type AddNodes = Extract<NodeGraphAction, { type: "addNodes" }>
const addNodesOf = (log: NodeGraphAction[]): AddNodes | undefined =>
    log.find((a): a is AddNodes => a.type === "addNodes")

describe("svg drop e2e - new Frame on the board", () => {
    test("dropping an .svg creates ONE Frame sized to the document with its paths + group as members, in one action", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        const path = writeFixture()
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            // Liveness gate: the composite action must arrive.
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const action = addNodesOf(log)!

            expect(action.label).toBe("Import vector")
            expect(action.nodes).toHaveLength(1)
            const node = action.nodes[0]
            expect(node.type).toBe("vectorFrame")
            // Either separator: magerie.fs.join builds a backslash path on Windows.
            expect(node.label).toBe(path.split(/[\\/]/).pop()!.replace(/\.svg$/i, ""))
            // Both size homes agree (node rect + params), per the frame contract.
            expect(node.width).toBe(120)
            expect(node.height).toBe(80)
            expect((node.params as { width: number }).width).toBe(120)
            expect((node.params as { height: number }).height).toBe(80)
            // A fresh frame is stateless: no Frame States fields stamped.
            expect((node.params as { states?: unknown }).states).toBe(undefined)
            // The SVG's own pixel size is the frame's OUTPUT resolution.
            expect((node.params as { outputWidth?: number }).outputWidth).toBe(120)
            expect((node.params as { outputHeight?: number }).outputHeight).toBe(80)

            // Members tagged to the new frame, ordered, uniquely identified.
            expect(action.paths).toHaveLength(2)
            expect(action.groups).toHaveLength(1)
            for (const p of action.paths!) expect(p.frameId).toBe(node.id)
            expect(action.groups![0].frameId).toBe(node.id)
            expect(action.groups![0].name).toBe("Layer_1")
            for (const p of action.paths!) expect(p.parentId).toBe(action.groups![0].id)
            const ids = new Set([node.id, ...action.paths!.map(p => p.id), ...action.groups!.map(g => g.id)])
            expect(ids.size).toBe(4)
            // Members sit inside the frame rect (world space, frame top-left origin).
            const rect = action.paths![0]
            for (const a of rect.anchors) {
                expect(a.x >= node.x && a.x <= node.x + 120).toBe(true)
                expect(a.y >= node.y && a.y <= node.y + 80).toBe(true)
            }
            expect(rect.style.fill).toBe("#ff0000")
            expect(action.paths![1].style.stroke).toBe("#0000ff")
            expect(action.paths![1].style.strokeWidth).toBe(4)

            // The drop auto-selects the new frame (same rule as image drops).
            await settle("getNodeGraphDebugState().selectedNodeIds.length === 1", () => getNodeGraphDebugState().selectedNodeIds.length === 1)
            expect(getNodeGraphDebugState().selectedNodeIds[0]).toBe(node.id)
            // Exactly one action for the whole drop: no per-path addVectorPath.
            expect(log.filter(a => a.type === "addVectorPath")).toHaveLength(0)
            expect(log.filter(a => a.type === "addNodes")).toHaveLength(1)
        } finally {
            magerie.fs.delete(path)
        }
    })

    test("a 4000 px document lands at the display cap with its native size as output", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        const path = writeFixture(`<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="2000" viewBox="0 0 4000 2000"><rect width="4000" height="2000" fill="#ff0000"/><rect x="1000" y="500" width="2000" height="1000" fill="#0000ff" stroke="#000" stroke-width="40"/></svg>`)
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const node = addNodesOf(log)!.nodes[0]
            expect(node.width).toBe(1024)
            expect(node.height).toBe(512)
            const p = node.params as { width: number; height: number; outputWidth?: number; outputHeight?: number }
            expect(p.width).toBe(1024)
            expect(p.outputWidth).toBe(4000)
            expect(p.outputHeight).toBe(2000)
            // Members scaled with the display size (stroke too), inside the frame rect.
            const inner = addNodesOf(log)!.paths![1]
            const xs = inner.anchors.map(q => q.x)
            expect(Math.round(Math.max(...xs) - Math.min(...xs))).toBe(512)
            expect(Math.round(inner.style.strokeWidth * 100) / 100).toBe(10.24)
        } finally {
            magerie.fs.delete(path)
        }
    })

    test("an unreadable document produces no action (and no crash)", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        const path = writeFixture("<html><body>not svg</body></html>")
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await wallSleep(150)
            flushAll()
            expect(addNodesOf(log)).toBe(undefined)
        } finally {
            magerie.fs.delete(path)
        }
    })
})

describe("svg drop e2e - onto an existing Frame", () => {
    test("members join the frame under the drop point; no new node", async () => {
        const log: NodeGraphAction[] = []
        // A frame large enough to contain the container centre whatever the
        // initial pan: injectFileDrop lands at the node-graph element's centre.
        const graph: Graph = { nodes: [frame("vf1", -2000, -2000, 6000, 6000)], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} />)
        const path = writeFixture()
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const action = addNodesOf(log)!
            expect(action.nodes).toHaveLength(0)
            expect(action.paths).toHaveLength(2)
            expect(action.groups).toHaveLength(1)
            for (const p of action.paths!) expect(p.frameId).toBe("vf1")
            expect(action.groups![0].frameId).toBe("vf1")
            // Fits half the frame's short side (3000): a 120-wide document
            // is not upscaled, so it keeps its natural 120x80 extent.
            const xs = action.paths!.flatMap(p => p.anchors.map(a => a.x))
            const ys = action.paths!.flatMap(p => p.anchors.map(a => a.y))
            const w = Math.max(...xs) - Math.min(...xs)
            expect(Math.abs(w - 115) < 1).toBe(true) // rect 0..60 + circle 65..115
            expect(Math.max(...ys) - Math.min(...ys) <= 80.01).toBe(true)
            // Nothing selected: no node was added.
            await wallSleep(50)
            flushAll()
            expect(getNodeGraphDebugState().selectedNodeIds).toHaveLength(0)
        } finally {
            magerie.fs.delete(path)
        }
    })
})

// Reducer + undo contract for addNodes carrying members

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void; undo: () => void; redo: () => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction, undo, redo } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction, undo, redo }
    return null
}

describe("svg drop - addNodes with members is one reducer step and one undo entry", () => {
    beforeEach(() => { harness = null })

    test("appends node + paths + groups together; undo removes all three; redo restores", () => {
        const initial: Graph = { nodes: [], connections: [], annotations: { strokes: [], paths: [] } }
        mountTestHarness(<ReducerHarness initial={initial} />)
        const r = importSvg(FIXTURE_SVG, { newId: () => `m${Math.random().toString(36).slice(2)}`, frameId: "vf1" })
        const node = frame("vf1", 0, 0, r.width, r.height)
        harness!.dispatch({ type: "addNodes", nodes: [node], paths: r.paths, groups: r.groups, label: "Import vector" })
        flushAll()
        expect(harness!.graph.nodes).toHaveLength(1)
        expect(harness!.graph.annotations?.paths).toHaveLength(2)
        expect(harness!.graph.annotations?.groups).toHaveLength(1)
        expect(harness!.graph.annotations?.strokes).toEqual([])

        harness!.undo()
        flushAll()
        expect(harness!.graph.nodes).toHaveLength(0)
        expect(harness!.graph.annotations?.paths ?? []).toHaveLength(0)
        expect(harness!.graph.annotations?.groups ?? []).toHaveLength(0)

        harness!.redo()
        flushAll()
        expect(harness!.graph.nodes).toHaveLength(1)
        expect(harness!.graph.annotations?.paths).toHaveLength(2)
        expect(harness!.graph.annotations?.groups).toHaveLength(1)
    })

    test("members with an empty node list still apply (import into an existing frame)", () => {
        const initial: Graph = { nodes: [frame("vf1", 0, 0, 200, 200)], connections: [], annotations: { strokes: [], paths: [] } }
        mountTestHarness(<ReducerHarness initial={initial} />)
        const r = importSvg(FIXTURE_SVG, { newId: () => `m${Math.random().toString(36).slice(2)}`, frameId: "vf1" })
        const before = harness!.graph
        harness!.dispatch({ type: "addNodes", nodes: [], paths: r.paths, groups: r.groups })
        flushAll()
        expect(harness!.graph === before).toBe(false)
        expect(harness!.graph.annotations?.paths).toHaveLength(2)
        // An addNodes with nothing at all is still a no-op (same ref).
        const mid = harness!.graph
        harness!.dispatch({ type: "addNodes", nodes: [] })
        flushAll()
        expect(harness!.graph).toBe(mid)
    })
})

// Raster: the imported document renders through the Frame executor

describeIf(isGPUAvailable(), "svg drop - imported members rasterize through the Frame node", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("the red rect and the blue ring land where the SVG put them", async () => {
        const r = importSvg(FIXTURE_SVG, { newId: () => `m${Math.random().toString(36).slice(2)}`, frameId: "vf1", origin: { x: 300, y: 200 } })
        const node = frame("vf1", 300, 200, r.width, r.height)
        const members = computeFrameMembers(node, r.paths, r.groups)
        expect(members).toHaveLength(2)
        const ctx = createMockContext({ gpu })
        const params = { width: 120, height: 80, backgroundColor: "#ffffff", clipContents: true, pixelRatio: 1, _members: members }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const handle = result[0].output.handle as { textureId: string; width: number }
        const tex = handle.textureId
        expect(handle.width).toBe(120)
        assertGPUPixel(tex, 30, 40, { r: 255, g: 0, b: 0, a: 255 }, 8)    // inside the red rect
        assertGPUPixel(tex, 90, 40, { r: 255, g: 255, b: 255, a: 255 }, 8) // circle centre: background
        assertGPUPixel(tex, 115, 40, { r: 0, g: 0, b: 255, a: 255 }, 40)  // on the 4px ring at x = 90 + 25
        gpu.releaseTexture(tex)
    })

    test("a clip-path cuts the raster: a red square clipped to a circle (#1006)", async () => {
        const svg = `<svg width="100" height="100" viewBox="0 0 100 100"><defs><clipPath id="c"><circle cx="50" cy="50" r="40"/></clipPath></defs>
            <rect width="100" height="100" fill="#ff0000" clip-path="url(#c)"/></svg>`
        const r = importSvg(svg, { newId: () => `m${Math.random().toString(36).slice(2)}`, frameId: "vf1", origin: { x: 300, y: 200 } })
        const members = computeFrameMembers(frame("vf1", 300, 200, r.width, r.height), r.paths, r.groups)
        const ctx = createMockContext({ gpu })
        const params = { width: 100, height: 100, backgroundColor: "#ffffff", clipContents: true, pixelRatio: 1, _members: members }
        const result = await vectorFrameNode.execute(params as never, ctx)
        if (result[0].output.type !== "image") throw new Error("no image")
        const tex = (result[0].output.handle as { textureId: string }).textureId
        assertGPUPixel(tex, 50, 50, { r: 255, g: 0, b: 0, a: 255 }, 8)    // inside the circle
        assertGPUPixel(tex, 5, 5, { r: 255, g: 255, b: 255, a: 255 }, 8)  // the square's corner, outside it
        gpu.releaseTexture(tex)
    })
})




