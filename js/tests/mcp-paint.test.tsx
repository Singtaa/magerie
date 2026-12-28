// MCP paint tool (#524) — agent strokes through the REAL brush pipeline.
//
// Two layers:
//   1. Unit (no GPU): createMCPContext + a mock bridge that captures calls.
//      Pins the canvas-px → container coordinate mapping (contain transform
//      inverse, node rotation, viewport), the settings override construction
//      (size scaling, tool blend modes, color/opacity), and every loud
//      validation failure.
//   2. E2E (GPU): the paint-frame-batching harness pattern — a REAL
//      usePainting instance wired as the bridge — driven through the actual
//      paintTool handler, with pixel readback asserting dabs landed where
//      the canvas-pixel request said they would (the real-flow doctrine:
//      never test paint through a bypass path).

import React, { useCallback, useRef, useState } from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { createMCPContext } from "../src/mcp"
import { executePaintRequest, densifyPolyline } from "../src/mcp/paint"
import { paintTool } from "../src/mcp/tools"
import { MAX_STROKES_FILE_BYTES } from "../src/mcp/strokesFile"
import type { MCPContext, PaintRequest, PaintResult, MCPAppRefs } from "../src/mcp/types"
import { usePainting } from "../src/node-graph/hooks"
import { usePaintBridgeSurface } from "../src/node-graph/hooks/usePaintBridgeSurface"
import { buildPolygonFillPolylines, countFillPoints, pointInPolygon } from "../src/mcp/paintFill"
import { isGPUAvailable } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { GraphCommandBridge, GraphNode, Connection } from "../src/node-graph/types"
import type { Graph } from "../src/graph-model"
import type { Layer } from "../src/nodes"
import type { BrushSettings } from "../src/brush"

/** These refs wire no pacing scheduler, so paint stays synchronous (paced
 *  painting is covered by mcp-paint-paced.test.tsx): narrow the result. */
type SyncPaintContext = Omit<MCPContext, "paintStrokes"> & { paintStrokes(windowId: string, req: PaintRequest): PaintResult }
function syncPaint(ctx: MCPContext): SyncPaintContext {
    return {
        ...ctx,
        paintStrokes: (windowId, req) => {
            const out = ctx.paintStrokes(windowId, req)
            if (out instanceof Promise) throw new Error("paint was paced in a test context")
            return out
        },
    }
}

// Unit layer — mock bridge captures the stroke calls

interface CapturedBegin {
    x: number; y: number; pressure: number; viewportScale: number
    settings: BrushSettings | undefined
}

function makeImageNode(over: Partial<GraphNode> = {}): GraphNode {
    return {
        id: "img1", type: "image", label: "img1",
        x: 100, y: 50, width: 256, height: 256,
        inputs: [], outputs: [], params: {},
        ...over,
    } as GraphNode
}

function makeMockSetup(nodeOver: Partial<GraphNode> = {}, opts: {
    target?: { texId?: string; texW: number; texH: number; scale: number; offsetX: number; offsetY: number } | null
    viewport?: { x: number; y: number; scale: number; width: number; height: number }
    stroking?: boolean
    floodResult?: { ok: boolean; error?: string }
    /** Other nodes and wires on the board (a feed into the Image). */
    extraNodes?: GraphNode[]
    connections?: Connection[]
} = {}) {
    const node = makeImageNode(nodeOver)
    const graph: Graph = { nodes: [node, ...(opts.extraNodes ?? [])], connections: opts.connections ?? [] }
    const begins: CapturedBegin[] = []
    const moves: Array<{ x: number; y: number; pressure: number }> = []
    const floods: Array<{ x: number; y: number; color: { r: number; g: number; b: number }; threshold: number }> = []
    const groups: Array<{ opened: boolean; folded: number; label?: string; endsAtOpen?: number }> = []
    let ends = 0
    const bridge = {
        floodFillPaint: (_nodeId: string, x: number, y: number, color: { r: number; g: number; b: number }, threshold: number) => {
            floods.push({ x, y, color, threshold })
            return opts.floodResult ?? { ok: true }
        },
        isStroking: () => opts.stroking ?? false,
        getViewport: () => opts.viewport ?? { x: 0, y: 0, scale: 1, width: 1200, height: 800 },
        getPaintTarget: () => opts.target === undefined
            ? { texW: 512, texH: 512, scale: 0.5, offsetX: 0, offsetY: 0 }
            : opts.target,
        beginPaintStroke: (x: number, y: number, pressure: number, viewportScale: number, _tx?: number, _ty?: number, _ts?: number, settings?: BrushSettings) => {
            begins.push({ x, y, pressure, viewportScale, settings })
        },
        continuePaintStroke: (x: number, y: number, pressure: number) => {
            moves.push({ x, y, pressure })
            return true
        },
        endPaintStroke: () => { ends++; return true },
        beginPaintGroup: () => { groups.push({ opened: true, folded: 0 }) },
        endPaintGroup: (label: string) => { const g = groups[groups.length - 1]; if (g) { g.label = label; g.folded = ends - (g.endsAtOpen ?? 0) } return g?.folded ?? 0 },
    } as unknown as GraphCommandBridge
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "t.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {}, redo: () => {},
        getCanUndo: () => false, getCanRedo: () => false,
    }
    return { ctx: syncPaint(createMCPContext(refs)), begins, moves, floods, groups, endsRef: () => ends }
}

describe("MCP paint — coordinate mapping (unit)", () => {
    test("canvas px map through contain scale + node position + viewport", () => {
        // tex 512² shown at contain scale 0.5 in a 256² node at (100,50);
        // viewport pan (10,20) zoom 2. Canvas (256,256) → local (128,128) →
        // world (228,178) → container (466,376).
        const { ctx, begins } = makeMockSetup({}, { viewport: { x: 10, y: 20, scale: 2, width: 1200, height: 800 } })
        // Short stroke (under the #533 dab-budget split) so exactly one
        // begin fires and the mapping of the FIRST point is assertable.
        const res = ctx.paintStrokes("main", {
            nodeId: "img1",
            strokes: [{ points: [{ x: 256, y: 256 }, { x: 200, y: 200 }] }],
        })
        expect(res.ok).toBe(true)
        expect(begins.length).toBe(1)
        expect(begins[0].x).toBeCloseTo(466, 5)
        expect(begins[0].y).toBeCloseTo(376, 5)
        expect(begins[0].viewportScale).toBe(2)
        expect(begins[0].pressure).toBeCloseTo(0.5, 5) // default pressure
    })

    test("letterbox offsets shift the mapped point", () => {
        // 512x256 tex in a square 256 content box: scale 0.5, visible
        // 256x128, offsetY = 64. Canvas (0,0) → local (0,64) → world
        // (100,114) → container (100,114) at identity viewport.
        const { ctx, begins } = makeMockSetup({}, {
            target: { texW: 512, texH: 256, scale: 0.5, offsetX: 0, offsetY: 64 },
        })
        ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [{ x: 0, y: 0 }] }] })
        expect(begins[0].x).toBeCloseTo(100, 5)
        expect(begins[0].y).toBeCloseTo(114, 5)
    })

    test("node rotation rotates the mapped point about the node center", () => {
        // 200² node at origin, rot 90°: local (150,100) → (100,150)
        // (forward of dabOverlapsNode's inverse mapping).
        const { ctx, begins } = makeMockSetup(
            { x: 0, y: 0, width: 200, height: 200, rotation: Math.PI / 2 },
            { target: { texW: 200, texH: 200, scale: 1, offsetX: 0, offsetY: 0 } },
        )
        ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [{ x: 150, y: 100 }] }] })
        expect(begins[0].x).toBeCloseTo(100, 4)
        expect(begins[0].y).toBeCloseTo(150, 4)
    })

    test("settings override: size scales by contain × viewport; tool sets blend; color/opacity apply", () => {
        const { ctx, begins } = makeMockSetup({}, { viewport: { x: 0, y: 0, scale: 2, width: 1200, height: 800 } })
        const res = ctx.paintStrokes("main", {
            nodeId: "img1", tool: "eraser", size: 20, opacity: 3, color: "#ff0000",
            strokes: [{ points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }],
        })
        expect(res.ok).toBe(true)
        const s = begins[0].settings!
        // 20 canvas px × contain 0.5 × zoom 2 = 20 screen px
        expect(s.size).toBeCloseTo(20, 5)
        expect(s.blendMode).toBe("erase")
        expect(s.opacity).toBe(1) // clamped from 3
        expect(s.color.r).toBeCloseTo(1, 3)
        expect(s.color.g).toBeCloseTo(0, 3)
    })

    test("stroke shape: begin at first point, continue for the rest, one end per stroke", () => {
        const { ctx, begins, moves, endsRef } = makeMockSetup()
        const res = ctx.paintStrokes("main", {
            nodeId: "img1",
            // Short segments (<= MAX_SEGMENT_PX) so densification is a no-op
            // and the call maps 1:1 onto begin/continue/end.
            strokes: [
                { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 8, y: 0 }] },
                { points: [{ x: 5, y: 5 }] },
            ],
        })
        expect(res.ok).toBe(true)
        expect(res.strokes).toBe(2)
        expect(res.points).toBe(4)
        expect(begins.length).toBe(2)
        expect(moves.length).toBe(2)
        expect(endsRef()).toBe(2)
    })

    test("per-stroke overrides: each stroke carries its own tool/color/size settings", () => {
        const { ctx, begins } = makeMockSetup()
        const res = ctx.paintStrokes("main", {
            nodeId: "img1", tool: "brush", color: "#000000", size: 10,
            strokes: [
                { points: [{ x: 1, y: 1 }] },
                { color: "#ffffff", size: 20, points: [{ x: 2, y: 2 }] },
                { tool: "eraser", points: [{ x: 3, y: 3 }] },
            ],
        })
        expect(res.ok).toBe(true)
        expect(begins.length).toBe(3)
        expect(begins[0].settings!.color.r).toBeCloseTo(0, 3)
        expect(begins[0].settings!.size).toBeCloseTo(5, 5) // 10 canvas px × contain 0.5 × zoom 1
        expect(begins[1].settings!.color.r).toBeCloseTo(1, 3)
        expect(begins[1].settings!.size).toBeCloseTo(10, 5)
        expect(begins[1].settings!.blendMode).toBe("normal")
        expect(begins[2].settings!.blendMode).toBe("erase")
    })

    test("an invalid per-stroke override fails the WHOLE call before any paint lands", () => {
        const { ctx, begins } = makeMockSetup()
        const res = ctx.paintStrokes("main", {
            nodeId: "img1",
            strokes: [
                { points: [{ x: 1, y: 1 }] },
                { color: "not-a-color", points: [{ x: 2, y: 2 }] },
            ],
        })
        expect(res.ok).toBe(false)
        expect((res.error ?? "").includes("Stroke 1")).toBe(true)
        expect(begins.length).toBe(0)
    })

    test("result reports the LIVE texture id; no encoder means no thumbnail", () => {
        const { ctx } = makeMockSetup({}, {
            target: { texId: "live-tex", texW: 512, texH: 512, scale: 0.5, offsetX: 0, offsetY: 0 },
        })
        const res = ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [{ x: 1, y: 1 }] }] })
        expect(res.ok).toBe(true)
        expect(res.textureId).toBe("live-tex")
        expect(res.thumbnail).toBe(undefined)
    })

    test("thumbnail encodes the live texture re-resolved AFTER the strokes (first-stroke blank fix)", () => {
        // The bug from the first field test: thumbnails read the cached
        // pipeline output, which doesn't reference the session texture the
        // FIRST stroke creates — agents got a blank image back. The encoder
        // must be fed getPaintTarget's post-stroke texId instead.
        const node = makeImageNode()
        const graph: Graph = { nodes: [node], connections: [] }
        let strokesLanded = 0
        const bridge = {
            isStroking: () => false,
            getViewport: () => ({ x: 0, y: 0, scale: 1, width: 1200, height: 800 }),
            // Before any stroke the node has its original texture; the first
            // endStroke swaps in the fresh session composite.
            getPaintTarget: () => ({
                texId: strokesLanded > 0 ? "session-tex" : "stale-tex",
                texW: 512, texH: 512, scale: 0.5, offsetX: 0, offsetY: 0,
            }),
            beginPaintStroke: () => {},
            continuePaintStroke: () => true,
            endPaintStroke: () => { strokesLanded++; return true },
            beginPaintGroup: () => {},
            endPaintGroup: () => 1,
            floodFillPaint: () => ({ ok: true }),
        } as unknown as GraphCommandBridge
        const encoded: Array<{ texId: string; maxSize: number }> = []
        const res = executePaintRequest(graph, bridge, { nodeId: "img1", strokes: [{ points: [{ x: 1, y: 1 }] }] },
            (texId, _w, _h, maxSize) => { encoded.push({ texId, maxSize }); return { base64: "b64", mime: "image/jpeg" } })
        expect(res.ok).toBe(true)
        expect(encoded.length).toBe(1)
        expect(encoded[0].texId).toBe("session-tex")
        expect(res.textureId).toBe("session-tex")
        expect(res.thumbnail).toBe("b64")
    })
})

describe("MCP paint — polyline densification (unit)", () => {
    test("long segments resample to <= 8px; pressure lerps; short input untouched", () => {
        // #533: sparse input (long segments) loses its interpolated dabs at
        // commit. Densifying before the engine is the fix.
        const sparse = densifyPolyline([{ x: 0, y: 0, pressure: 0 }, { x: 80, y: 0, pressure: 1 }])
        expect(sparse.length).toBe(11)  // 80px / 8px + the start point
        for (let i = 1; i < sparse.length; i++) {
            expect(Math.hypot(sparse[i].x - sparse[i - 1].x, sparse[i].y - sparse[i - 1].y)).toBeLessThan(8.01)
        }
        expect(sparse[0].pressure).toBe(0)
        expect(sparse[sparse.length - 1].pressure).toBeCloseTo(1, 5)
        expect(sparse[5].pressure).toBeCloseTo(0.5, 5)

        const dense = densifyPolyline([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 8, y: 0 }])
        expect(dense.length).toBe(3)
        const single = densifyPolyline([{ x: 3, y: 3 }])
        expect(single.length).toBe(1)
    })
})

describe("MCP paint — validation (unit)", () => {
    test("unknown node fails loudly", () => {
        const { ctx } = makeMockSetup()
        const res = ctx.paintStrokes("main", { nodeId: "ghost", strokes: [{ points: [{ x: 0, y: 0 }] }] })
        expect(res.ok).toBe(false)
        expect((res.error ?? "").includes("Node not found")).toBe(true)
    })

    test("non-image node is rejected", () => {
        const { ctx } = makeMockSetup({ type: "noise" })
        const res = ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [{ x: 0, y: 0 }] }] })
        expect(res.ok).toBe(false)
    })

    test("busy while the user is mid-stroke", () => {
        const { ctx } = makeMockSetup({}, { stroking: true })
        const res = ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [{ x: 0, y: 0 }] }] })
        expect(res.ok).toBe(false)
        expect((res.error ?? "").includes("in progress")).toBe(true)
    })

    test("point cap, empty strokes, bad color, bad tool, unpaintable target", () => {
        const { ctx } = makeMockSetup()
        const big = { nodeId: "img1", strokes: [{ points: Array.from({ length: 2001 }, (_, i) => ({ x: i, y: 0 })) }] }
        expect(ctx.paintStrokes("main", big).ok).toBe(false)
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokes: [] }).ok).toBe(false)
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [] }] }).ok).toBe(false)
        expect(ctx.paintStrokes("main", { nodeId: "img1", color: "red", strokes: [{ points: [{ x: 0, y: 0 }] }] }).ok).toBe(false)
        expect(ctx.paintStrokes("main", { nodeId: "img1", tool: "laser" as unknown as PaintRequest["tool"], strokes: [{ points: [{ x: 0, y: 0 }] }] }).ok).toBe(false)
        const { ctx: ctx2 } = makeMockSetup({}, { target: null })
        expect(ctx2.paintStrokes("main", { nodeId: "img1", strokes: [{ points: [{ x: 0, y: 0 }] }] }).ok).toBe(false)
    })
})

describe("MCP paint - a wired Image does not paint (unit)", () => {
    // Field-found: paint on an Image fed by a wire answered ok and made an
    // undo entry, while the node kept showing its feed, so the stroke was
    // nowhere to be seen. The board does not paint such a node (usePainting's
    // paintable set); paint must refuse it too.
    const feedNode = makeImageNode({ id: "src1", label: "Photo", type: "noise", x: -300 })
    const wire = { id: "w1", fromNodeId: "src1", fromPortId: "src1-out-image", toNodeId: "img1", toPortId: "img1-in-image" } as Connection
    const req = { nodeId: "img1", strokes: [{ points: [{ x: 10, y: 10 }, { x: 60, y: 10 }] }] }

    test("unwired, the same call paints (the trigger is live)", () => {
        const { ctx, begins } = makeMockSetup({}, { extraNodes: [feedNode] })
        const res = ctx.paintStrokes("main", req)
        expect(res.ok).toBe(true)
        expect(begins.length).toBe(1)
    })

    test("wired: refused with the feed named and what to paint instead; no stroke, no undo group", () => {
        const { ctx, begins, groups, endsRef } = makeMockSetup({}, { extraNodes: [feedNode], connections: [wire] })
        const res = ctx.paintStrokes("main", req)
        expect(res.ok).toBe(false)
        const err = res.error ?? ""
        expect(err.includes("\"Photo\"")).toBe(true)
        expect(err.includes("Paint an Image node with nothing wired")).toBe(true)
        expect(err.includes("Nothing was painted")).toBe(true)
        expect(begins.length).toBe(0)
        expect(endsRef()).toBe(0)
        expect(groups.length).toBe(0)
        expect(res.undoEntries ?? 0).toBe(0)
    })

    test("wired but locked keeps its own canvas, so it paints, as on the board", () => {
        const { ctx, begins } = makeMockSetup({ params: { locked: true } }, { extraNodes: [feedNode], connections: [wire] })
        expect(ctx.paintStrokes("main", req).ok).toBe(true)
        expect(begins.length).toBe(1)
    })

    test("an Image instance is refused, naming its source", () => {
        const { ctx, begins } = makeMockSetup({ instanceOf: "imgSource" })
        const res = ctx.paintStrokes("main", req)
        expect(res.ok).toBe(false)
        expect((res.error ?? "").includes("\"imgSource\"")).toBe(true)
        expect(begins.length).toBe(0)
    })
})

// Fill primitives (unit)

describe("MCP paint — polygon fill geometry (unit)", () => {
    const rect = [
        { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 180 }, { x: 100, y: 180 },
    ]

    test("convex rect: ONE polyline (outline + connected zigzag), points inside bounds", () => {
        const polylines = buildPolygonFillPolylines(rect, 8)
        expect(polylines.length).toBe(1)
        const line = polylines[0]
        // Outline loop first (5 points), then at least a few scan segments.
        expect(line.length).toBeGreaterThan(10)
        for (const p of line) {
            expect(p.x >= 100 && p.x <= 200).toBe(true)
            expect(p.y >= 100 && p.y <= 180).toBe(true)
        }
        expect(countFillPoints(polylines)).toBe(line.length)
    })

    test("concave U-shape: splits rather than painting connectors outside", () => {
        // A "U": two 40px-wide towers joined at the bottom; the gap between
        // towers (x 140..160, y above 160) is OUTSIDE the polygon.
        const u = [
            { x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 160 },
            { x: 160, y: 160 }, { x: 160, y: 100 }, { x: 200, y: 100 },
            { x: 200, y: 200 }, { x: 100, y: 200 },
        ]
        const polylines = buildPolygonFillPolylines(u, 6)
        expect(polylines.length).toBeGreaterThan(1)
        // No generated point may sit in the gap between the towers.
        for (const line of polylines) {
            for (const p of line) {
                const inGap = p.x > 141 && p.x < 159 && p.y < 159
                expect(inGap).toBe(false)
            }
        }
    })

    test("pointInPolygon: even-odd basics", () => {
        expect(pointInPolygon(150, 140, rect)).toBe(true)
        expect(pointInPolygon(99, 140, rect)).toBe(false)
        expect(pointInPolygon(150, 99, rect)).toBe(false)
    })

    test("degenerate polygons return no polylines", () => {
        expect(buildPolygonFillPolylines([{ x: 0, y: 0 }, { x: 10, y: 0 }], 6).length).toBe(0)
        expect(buildPolygonFillPolylines([{ x: 0, y: 5 }, { x: 10, y: 5 }, { x: 20, y: 5 }], 6).length).toBe(0)
    })
})

describe("MCP paint — fill + flood orchestration (unit)", () => {
    test("fill stroke expands to uniform-coverage strokes; undoEntries reported", () => {
        const { ctx, begins } = makeMockSetup({}, {
            target: { texW: 512, texH: 512, scale: 1, offsetX: 0, offsetY: 0 },
        })
        const res = ctx.paintStrokes("main", {
            nodeId: "img1", color: "#00ff00", size: 8, opacity: 1,
            strokes: [{ fill: true, points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 180 }, { x: 100, y: 180 }] }],
        })
        expect(res.ok).toBe(true)
        expect(begins.length).toBeGreaterThan(0)
        // Grouped: many engine strokes, ONE undo entry.
        expect(res.undoEntries).toBe(1)
        // Fill settings: uniform coverage (no dynamics, no jitter).
        const s = begins[0].settings!
        expect(s.dynamics).toBe(undefined)
        expect(s.jitterLateral).toBe(0)
        expect(s.color.g).toBeCloseTo(1, 3)
    })

    test("a fill folds into ONE undo entry via the paint group (not one per scan line)", () => {
        // Field-reported: a 25-stroke drawing reported undoEntries 533 (one
        // per generated scan line) — and 500+ entries blow the native canvas
        // history cap (100), making the fill unrevertable.
        const { ctx, begins, groups } = makeMockSetup({}, {
            target: { texW: 512, texH: 512, scale: 1, offsetX: 0, offsetY: 0 },
        })
        const res = ctx.paintStrokes("main", {
            nodeId: "img1", color: "#00ff00", size: 6, opacity: 1,
            strokes: [{ fill: true, points: [{ x: 40, y: 40 }, { x: 400, y: 40 }, { x: 400, y: 400 }, { x: 40, y: 400 }] }],
        })
        expect(res.ok).toBe(true)
        // Scan-line expansion produces several engine strokes...
        expect(begins.length).toBeGreaterThan(0)
        // ...folded into one group = one undo entry.
        expect(groups.length).toBe(1)
        expect(res.undoEntries).toBe(1)
    })

    test("flood op calls the bridge with parsed color + default threshold", () => {
        const { ctx, floods, begins } = makeMockSetup()
        const res = ctx.paintStrokes("main", {
            nodeId: "img1",
            strokes: [{ flood: { x: 64, y: 96 }, color: "#0000ff" }],
        })
        expect(res.ok).toBe(true)
        expect(res.undoEntries).toBe(1)
        expect(begins.length).toBe(0)
        expect(floods.length).toBe(1)
        expect(floods[0].x).toBe(64)
        expect(floods[0].color.b).toBeCloseTo(1, 3)
        expect(floods[0].threshold).toBeCloseTo(0.15, 5)
    })

    test("flood validation: requires a color; rejects points alongside flood", () => {
        const { ctx, floods } = makeMockSetup()
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokes: [{ flood: { x: 1, y: 1 } }] }).ok).toBe(false)
        expect(ctx.paintStrokes("main", {
            nodeId: "img1",
            strokes: [{ flood: { x: 1, y: 1 }, color: "#fff", points: [{ x: 0, y: 0 }] }],
        }).ok).toBe(false)
        expect(floods.length).toBe(0)
    })

    test("a failed flood reports what already landed via undoEntries", () => {
        const { ctx } = makeMockSetup({}, { floodResult: { ok: false, error: "kernels unavailable" } })
        const res = ctx.paintStrokes("main", {
            nodeId: "img1", color: "#ff0000",
            strokes: [
                { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] },
                { flood: { x: 5, y: 5 }, color: "#00ff00" },
            ],
        })
        expect(res.ok).toBe(false)
        expect(res.undoEntries).toBe(1)
        expect((res.error ?? "").includes("steps=1")).toBe(true)
    })
})

// strokesFile (agent plan item 23): the strokes array read from a jailed .json

describe("MCP paint — strokesFile (unit, real fs)", () => {
    let root = ""
    beforeEach(() => {
        root = magerie.fs.join(magerie.fs.tempDir, `magerie-strokes-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        magerie.fs.mkdir(root, true)
    })
    afterEach(async () => { await magerie.fs.deleteRecursive(root) })

    function writeJSON(name: string, body: unknown): string {
        const path = magerie.fs.join(root, name)
        const w = magerie.fs.writeFile(path, typeof body === "string" ? body : JSON.stringify(body))
        if (!w.ok) throw new Error(w.error.message)
        return path
    }
    const line = [{ points: [{ x: 256, y: 256 }, { x: 200, y: 200 }] }, { color: "#00ff00", points: [{ x: 10, y: 10 }, { x: 20, y: 20 }] }]

    test("a file of strokes paints exactly what the same strokes inline paint", () => {
        const inline = makeMockSetup()
        const fromFile = makeMockSetup()
        const r1 = inline.ctx.paintStrokes("main", { nodeId: "img1", strokes: line })
        const r2 = fromFile.ctx.paintStrokes("main", { nodeId: "img1", strokesFile: writeJSON("s.json", line) })
        expect(r1.ok).toBe(true)
        expect(r2.ok).toBe(true)
        expect(r2.strokes).toBe(2)
        expect(fromFile.begins.length).toBe(inline.begins.length)
        expect(fromFile.begins[0].x).toBeCloseTo(inline.begins[0].x, 5)
        expect(fromFile.begins[1].settings?.color).toEqual(inline.begins[1].settings?.color)
    })

    test("the object form { strokes: [...] } paints too, through the paint tool handler", () => {
        const { ctx, begins } = makeMockSetup()
        const out = paintTool.handle({ windowId: "main", nodeId: "img1", strokesFile: writeJSON("o.json", { strokes: line }) }, ctx)
        if (out instanceof Promise) throw new Error("paint was paced in a test context")
        expect(out.isError ?? false).toBe(false)
        expect(begins.length).toBe(2)
    })

    test("strokes and strokesFile together fail before any paint lands", () => {
        const { ctx, begins } = makeMockSetup()
        const path = writeJSON("both.json", line)
        const res = ctx.paintStrokes("main", { nodeId: "img1", strokes: line, strokesFile: path })
        expect(res.ok).toBe(false)
        expect(res.error).toBe("Pass strokes or strokesFile, not both.")
        expect(begins.length).toBe(0)
        // Liveness: the same file alone paints.
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokesFile: path }).ok).toBe(true)
        expect(begins.length).toBe(2)
    })

    test("the path goes through the jail: relative, non-.json, hidden folders and system roots are refused", () => {
        const { ctx, begins } = makeMockSetup()
        const txt = writeJSON("s.txt", line)
        const hiddenDir = magerie.fs.join(root, ".secret")
        magerie.fs.mkdir(hiddenDir, true)
        const hidden = magerie.fs.join(hiddenDir, "s.json")
        magerie.fs.writeFile(hidden, JSON.stringify(line))
        for (const strokesFile of ["s.json", txt, hidden, "/etc/s.json"]) {
            const res = ctx.paintStrokes("main", { nodeId: "img1", strokesFile })
            expect(res.ok).toBe(false)
            expect((res.error ?? "").startsWith("strokesFile: ")).toBe(true)
        }
        expect((ctx.paintStrokes("main", { nodeId: "img1", strokesFile: hidden }).error ?? "").includes("Hidden")).toBe(true)
        expect(begins.length).toBe(0)
        // Liveness: the same strokes one folder up paint.
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokesFile: writeJSON("ok.json", line) }).ok).toBe(true)
    })

    test("a missing file, bad JSON, a wrong shape and an oversized file fail loudly", () => {
        const { ctx, begins } = makeMockSetup()
        const errorOf = (strokesFile: string) => ctx.paintStrokes("main", { nodeId: "img1", strokesFile }).error ?? ""
        expect(errorOf(magerie.fs.join(root, "absent.json")).startsWith("strokesFile: ")).toBe(true)
        expect(errorOf(writeJSON("bad.json", "[{ points: ")).includes("not valid JSON")).toBe(true)
        // The parse error never echoes the file: QuickJS quotes the bad token.
        const leak = errorOf(writeJSON("secret.json", "SECRETWORD {"))
        expect(leak).toBe("strokesFile: not valid JSON.")
        expect(leak.includes("SECRETWORD")).toBe(false)
        expect(errorOf(writeJSON("shape.json", { points: [] })).includes("a JSON array of strokes")).toBe(true)
        expect(errorOf(writeJSON("big.json", " ".repeat(MAX_STROKES_FILE_BYTES + 1))).includes("byte limit")).toBe(true)
        expect(begins.length).toBe(0)
    })

    test("strokes from a file obey the same caps and validation as inline strokes", () => {
        const { ctx, begins } = makeMockSetup()
        const tooMany = [{ points: Array.from({ length: 2001 }, (_, i) => ({ x: i, y: 0 })) }]
        expect((ctx.paintStrokes("main", { nodeId: "img1", strokesFile: writeJSON("cap.json", tooMany) }).error ?? "").includes("Too many points")).toBe(true)
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokesFile: writeJSON("empty.json", []) }).ok).toBe(false)
        expect(ctx.paintStrokes("main", { nodeId: "img1", strokesFile: writeJSON("color.json", [{ color: "red", points: [{ x: 0, y: 0 }] }]) }).ok).toBe(false)
        expect(begins.length).toBe(0)
    })
})

// E2E layer — REAL usePainting as the bridge, driven through the tool handler

const NODE_ID = "img-mcp-paint"
const CANVAS = 256

function makeLayer(id: string): Layer {
    return {
        id, name: id,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

interface E2EAPI {
    ctx: SyncPaintContext
    pixel: (x: number, y: number) => { r: number; g: number; b: number; a: number }
    sessionTextureId: () => string
    /** RGBA of the ACTIVE LAYER texture (what the flood fill reads). */
    layerPixel: (x: number, y: number) => { r: number; g: number; b: number; a: number }
    /** The steps the rig's own ActionLog can undo: what really landed. */
    undoCount: () => number
}

let e2e: E2EAPI | null = null

function E2EHarness() {
    const [nodes] = useState<GraphNode[]>([{
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: CANVAS, height: CANVAS,
        params: { canvasWidth: CANVAS, canvasHeight: CANVAS, layers: [makeLayer("L1")], activeLayerId: "L1" },
    } as unknown as GraphNode])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback(() => {}, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
    } as unknown as Parameters<typeof usePainting>[0])

    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS, CANVAS)
    painting.syncNativeLayersForNode(NODE_ID, latestNodesRef.current[0].params!.layers as Layer[], "L1")

    // The PRODUCTION bridge surface (usePaintBridgeSurface) over the real
    // usePainting instance — strokes, paint-target geometry, and the
    // headless flood fill all run exactly the wiring NodeGraph ships.
    const paintSurface = usePaintBridgeSurface({
        latestNodesRef,
        resolveNodeTexture: painting.resolveNodeTexture,
        beginStroke: painting.beginStroke,
        continueStroke: painting.continueStroke,
        continueAgentStroke: painting.continueAgentStroke,
        endStroke: painting.endStroke,
        beginSurfaceStroke: painting.beginSurfaceStroke,
        // This rig never paints on a model.
        getBrushSettings: (): BrushSettings => { throw new Error("no brush on the MCP paint rig") },
        subscribeBrushSettings: () => () => {},
        beginPaintGroup: painting.beginPaintGroup,
        endPaintGroup: painting.endPaintGroup,
        getLiveComposite: (nodeId: string) => painting.nativeSessionsRef.current.get(nodeId)?.session.compositeTextureId,
        getColorDropTarget: painting.getColorDropTarget,
        commitColorDropFill: painting.commitColorDropFill,
        getLassoMaskFor: (node, w, h) => painting.getOrBuildLassoMask(node, null, w, h),
        // Image-node rig: no Flipbook, so no frame ops to route.
        flipbookAction: () => {},
    })
    const bridge = {
        isStroking: painting.isStroking,
        getViewport: () => ({ x: 0, y: 0, scale: 1, width: 400, height: 300 }),
        getPaintTarget: paintSurface.getPaintTarget,
        // Mirror useGraphCommandBridge's production lambda: the MCP-facing
        // 8-arg contract keeps settingsOverride 8th; the bridge inserts the
        // "scripted" device class before it (#395 P1c), which also marks the
        // stroke as the agent's (only continueAgentStroke continues it).
        beginPaintStroke: (cx: number, cy: number, pressure: number, vpScale: number, tiltX?: number, tiltY?: number, timestamp?: number, settingsOverride?: BrushSettings) =>
            paintSurface.beginStroke(cx, cy, pressure, vpScale, tiltX, tiltY, timestamp, "scripted", settingsOverride),
        continuePaintStroke: paintSurface.continueStroke,
        endPaintStroke: paintSurface.endStroke,
        beginPaintGroup: paintSurface.beginPaintGroup,
        endPaintGroup: paintSurface.endPaintGroup,
        floodFillPaint: paintSurface.floodFillPaint,
    } as unknown as GraphCommandBridge

    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: latestNodesRef.current, connections: latestConnectionsRef.current }),
        getDocumentName: () => "t.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {}, redo: () => {},
        getCanUndo: () => false, getCanRedo: () => false,
    }

    e2e = {
        ctx: syncPaint(createMCPContext(refs)),
        pixel: (x, y) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!entry) throw new Error("no native session")
            const pixels = magerie.gpu!.readbackTexture(entry.session.currentTextureId)
            if (!pixels) throw new Error("composite readback failed")
            const idx = (Math.round(y) * pixels.width + Math.round(x)) * 4
            return { r: pixels.data[idx], g: pixels.data[idx + 1], b: pixels.data[idx + 2], a: pixels.data[idx + 3] }
        },
        sessionTextureId: () => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!entry) throw new Error("no native session")
            return entry.session.currentTextureId
        },
        layerPixel: (x, y) => {
            const target = painting.getColorDropTarget(NODE_ID)
            if (!target) throw new Error("no color drop target")
            const pixels = magerie.gpu!.readbackTexture(target.layerTextureId)
            if (!pixels) throw new Error("layer readback failed")
            const idx = (Math.round(y) * pixels.width + Math.round(x)) * 4
            return { r: pixels.data[idx], g: pixels.data[idx + 1], b: pixels.data[idx + 2], a: pixels.data[idx + 3] }
        },
        undoCount: () => actionLog.getState().undoCount,
    }

    return <View testID="mcp-paint-harness" style={{ width: 400, height: 300 }} />
}

describeIf(isGPUAvailable(), "MCP paint — real brush pipeline e2e (#524)", () => {
    test("paint tool lands red dabs at the requested canvas pixels; eraser removes them", () => {
        e2e = null
        mountTestHarness(<E2EHarness />)
        flushAll()
        if (!e2e) throw new Error("harness not ready")
        // Module-level `let` mutated by the harness render: TS flow analysis
        // narrows it to null at the assignment above, so re-widen (the same
        // pattern paint-frame-batching.test.tsx uses).
        const { ctx, pixel } = e2e as unknown as E2EAPI

        // ONE call, two strokes with per-stroke overrides (the field-test
        // request): a red brush line, then an eraser pass over its middle —
        // via the ACTUAL tool handler (schema-level entry, like a client).
        const points = Array.from({ length: 25 }, (_, i) => ({ x: 40 + i * 6, y: 128, pressure: 0.9 }))
        const erasePoints = Array.from({ length: 9 }, (_, i) => ({ x: 104 + i * 6, y: 128 }))
        const result = paintTool.handle({
            nodeId: NODE_ID,
            tool: "brush",
            size: 8,
            color: "#ff0000",
            strokes: [
                { points },
                { tool: "eraser", size: 16, points: erasePoints },
            ],
            thumbnailSize: 0,
        }, ctx)
        if (result instanceof Promise) throw new Error("paint should be synchronous")
        expect(result.isError ?? false).toBe(false)
        const structured = result.structuredContent as { ok: boolean; points: number; strokes: number; textureId?: string }
        expect(structured.ok).toBe(true)
        expect(structured.strokes).toBe(2)
        expect(structured.points).toBe(34)

        // endStroke drained everything synchronously: pixels are already in.
        // The eraser stroke removed the middle of the red line...
        expect(pixel(128, 128).a).toBe(0)
        // ...while the untouched ends survive, in red (coordinate mapping +
        // per-stroke color, not luck).
        const start = pixel(44, 128)
        expect(start.a).toBeGreaterThan(0)
        expect(start.r).toBeGreaterThan(150)
        expect(start.g).toBeLessThan(80)
        expect(pixel(184, 128).a).toBeGreaterThan(0)
        // Off-path stays empty.
        expect(pixel(128, 40).a).toBe(0)
    })

    test("undoEntries is the steps the board really made, not the strokes sent", () => {
        // Fix (2): a reported count an agent then feeds to undo_redo must be
        // what landed, or its undo takes the person's work.
        e2e = null
        mountTestHarness(<E2EHarness />)
        flushAll()
        if (!e2e) throw new Error("harness not ready")
        const { ctx, pixel, undoCount } = e2e as unknown as E2EAPI
        const before = undoCount()
        const result = paintTool.handle({
            nodeId: NODE_ID, size: 8, color: "#ff0000", thumbnailSize: 0,
            strokes: [
                { points: [{ x: 40, y: 60 }, { x: 200, y: 60 }] },
                // Wholly off the 256 px canvas: no dab can land.
                { points: [{ x: 3000, y: 3000 }, { x: 3100, y: 3000 }] },
            ],
        }, ctx)
        if (result instanceof Promise) throw new Error("paint should be synchronous")
        flushAll()
        const structured = result.structuredContent as { ok: boolean; undoEntries: number }
        // Liveness: the on-canvas stroke landed.
        expect(pixel(120, 60).a).toBeGreaterThan(0)
        const made = undoCount() - before
        expect(made).toBeGreaterThan(0)
        expect(structured.undoEntries).toBe(made)
    })

    test("polygon fill: solid interior in one op; outside untouched", () => {
        e2e = null
        mountTestHarness(<E2EHarness />)
        flushAll()
        if (!e2e) throw new Error("harness not ready")
        const { ctx, pixel } = e2e as unknown as E2EAPI

        const result = paintTool.handle({
            nodeId: NODE_ID,
            strokes: [{
                fill: true, color: "#00c853", size: 8, opacity: 1,
                points: [{ x: 88, y: 88 }, { x: 168, y: 88 }, { x: 168, y: 168 }, { x: 88, y: 168 }],
            }],
            thumbnailSize: 0,
        }, ctx)
        if (result instanceof Promise) throw new Error("paint should be synchronous")
        const structured = result.structuredContent as { ok: boolean; undoEntries: number }
        expect(structured.ok).toBe(true)
        // The whole fill is ONE undo entry (paint group), however many
        // engine strokes the scan-line expansion + dab budget produced.
        expect(structured.undoEntries).toBe(1)

        // Interior solid green — center and off-center probes.
        for (const [x, y] of [[128, 128], [100, 100], [150, 150], [110, 155]] as const) {
            const px = pixel(x, y)
            expect(px.a).toBeGreaterThan(200)
            expect(px.g).toBeGreaterThan(120)
        }
        // Outside untouched.
        expect(pixel(60, 128).a).toBe(0)
        expect(pixel(128, 60).a).toBe(0)
    })

    test("flood fill: fills a closed region up to the drawn barrier", () => {
        e2e = null
        mountTestHarness(<E2EHarness />)
        flushAll()
        if (!e2e) throw new Error("harness not ready")
        const { ctx, pixel, layerPixel } = e2e as unknown as E2EAPI

        // Draw a thick closed red square outline, then flood its interior
        // blue from the center — one call, two ops.
        const outline = [
            { x: 80, y: 80 }, { x: 176, y: 80 }, { x: 176, y: 176 }, { x: 80, y: 176 }, { x: 80, y: 80 },
        ]
        // One call, two ops: the SPARSE outline (pins the smoothing-collapse
        // fix + the #533 dab-budget stroke splitting: the full path must
        // paint AND survive commit into the LAYER, not just the first dab)
        // followed by a flood that must see the just-committed barrier.
        const result = paintTool.handle({
            nodeId: NODE_ID,
            strokes: [
                { points: outline, color: "#d50000", size: 10, opacity: 1 },
                { flood: { x: 128, y: 128 }, color: "#2962ff" },
            ],
            thumbnailSize: 0,
        }, ctx)
        if (result instanceof Promise) throw new Error("paint should be synchronous")
        const structured = result.structuredContent as { ok: boolean; undoEntries: number }
        expect(structured.ok).toBe(true)
        // Outline (grouped) + flood = 2 entries.
        expect(structured.undoEntries).toBe(2)
        // The sparse outline is solid in the LAYER (what the flood
        // snapshotted): all four edge midpoints, not just the start corner.
        expect(layerPixel(128, 80).r).toBeGreaterThan(120)
        expect(layerPixel(128, 176).r).toBeGreaterThan(120)
        expect(layerPixel(80, 128).r).toBeGreaterThan(120)
        expect(layerPixel(176, 128).r).toBeGreaterThan(120)

        // Interior flooded blue.
        const mid = pixel(128, 128)
        expect(mid.a).toBeGreaterThan(200)
        expect(mid.b).toBeGreaterThan(120)
        expect(mid.r).toBeLessThan(120)
        // The barrier held: outside the square stays empty.
        expect(pixel(40, 128).a).toBe(0)
        expect(pixel(128, 40).a).toBe(0)
        // The outline itself is still red-dominant.
        const edge = pixel(80, 128)
        expect(edge.r).toBeGreaterThan(120)
    })
})
