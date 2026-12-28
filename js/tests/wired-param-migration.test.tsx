// Old boards keep their look where a WIRE drives the changed param (#719, #718).
//
// sdfShape v2 changed what Angle and Rotation mean for Arc and Ring, and Tile
// v2 flipped its offsets. migrateParams rewrites saved values, but a wired
// param ignores its saved value: the upstream number reaches the executor
// through the aligned input port (Rotation's declared `in-param-rotation`, and the
// registry's synthesized `in-param-angle` / `in-param-offsetX` /
// `in-param-offsetY`). So the loader inserts labelled Math nodes on those
// wires (360 - x, x + 180, -x; Ring's Angle is first held to 360 and wrapped,
// because v1 drew the full ring at 360 and over).
//
// Each case is a board as the pre-fix build saved it (paramsVersion 1), opened
// through the production path (openDocument -> migrateDocumentNodes ->
// documentNodesToGraphNodes) and executed by the native pipeline, which is
// where wired values reach params (MergeParamDrivingInputs). The Shape's
// "before" is the v1 kernel evaluated in JS (as shape-arc-sweep does); the
// Tile's is a v2 Tile at the negated static offset, which tile-offset-direction
// pins equal to the v1 kernel at the original one.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { getNodeRegistry } from "../src/nodes"
import {
    createDocument, openDocument, importPackage, runtimeGraphToSubgraph, NODE_PACKAGE_VERSION,
} from "../src/document"
import type { AnyDocumentNode, NodePackage, PackagedNode } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"
import { createGraphNode, graphToDocumentGraph, documentNodesToGraphNodes } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph"
import type { Connection } from "../src/graph-model"

const W = 128
const H = 128

// The v1 Arc and Ring, evaluated the way the kernel did (copied from
// shape-arc-sweep.test.tsx, which pins them against the v1 GPU images).

function legacyArc(px: number, py: number, angle: number, r: number, w: number): number {
    const ha = angle * 0.5
    const sx = Math.sin(ha), sy = Math.cos(ha)
    const qx = Math.abs(px), qy = py
    if (sy * qx > sx * qy) return Math.abs(Math.hypot(qx, qy) - r) - w * 0.5
    return Math.hypot(qx - sx * r, qy - sy * r) - w * 0.5
}

function legacyRing(px: number, py: number, angle: number, r: number, w: number): number {
    if (angle >= Math.PI * 2) return Math.abs(Math.hypot(px, py) - r) - w * 0.5
    const ha = angle * 0.5
    const sx = Math.sin(ha), sy = Math.cos(ha)
    const qx = Math.abs(px), qy = py
    const rd = Math.abs(Math.hypot(qx, qy) - r) - w * 0.5
    return Math.max(rd, -(sy * qx - sx * qy))
}

const SIZE = 1.4
const THICKNESS = 0.1

function legacyRender(shape: "arc" | "ring", angleDeg: number, rotationDeg: number): Uint8Array {
    const r = SIZE * 0.5, t = THICKNESS * SIZE, ang = angleDeg * Math.PI / 180
    const rot = rotationDeg * Math.PI / 180, c = Math.cos(rot), s = Math.sin(rot)
    const aa = 3 / Math.min(W, H)
    const out = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const ux = (x / W - 0.5) * 2, uy = (y / H - 0.5) * 2
            const rx = ux * c + uy * s, ry = -ux * s + uy * c
            const d = shape === "arc" ? legacyArc(rx, ry, ang, r, t) : legacyRing(rx, ry, ang, r, t)
            const k = Math.min(1, Math.max(0, (d + aa) / (2 * aa)))
            out[y * W + x] = Math.round((1 - k * k * (3 - 2 * k)) * 255)
        }
    }
    return out
}

function offBy2(a: Uint8Array, b: Uint8Array): number {
    let off = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 2) off++
    return off
}

// The old board

interface ShapeCase { id: string; shape: "arc" | "ring"; angle: number; rotation: number; wire: Array<"angle" | "rotation"> }

// angle / rotation: the values the old board drew with (wired or static).
const SHAPES: ShapeCase[] = [
    { id: "arcAngle", shape: "arc", angle: 120, rotation: 40, wire: ["angle"] },
    { id: "arcRot", shape: "arc", angle: 100, rotation: 30, wire: ["rotation"] },
    { id: "arcBoth", shape: "arc", angle: 200, rotation: 300, wire: ["angle", "rotation"] },
    { id: "ringAngle", shape: "ring", angle: 120, rotation: 0, wire: ["angle"] },
    // A wired Ring Angle at 360: v1 drew the full ring, and so must v2.
    { id: "ringAngle360", shape: "ring", angle: 360, rotation: 50, wire: ["angle"] },
    { id: "ringRot", shape: "ring", angle: 90, rotation: 210, wire: ["rotation"] },
    // Control: nothing wired, the static migration alone.
    { id: "arcStatic", shape: "arc", angle: 70, rotation: 15, wire: [] },
]

const TILES: Array<{ id: string; axis: "offsetX" | "offsetY"; value: number }> = [
    { id: "tileX", axis: "offsetX", value: 0.3 },
    { id: "tileY", axis: "offsetY", value: -0.2 },
]

function shapeParams(shape: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ...(getNodeRegistry().get("sdfShape")!.getDefaultParams() as unknown as Record<string, unknown>),
        shape, size: SIZE, thickness: THICKNESS, edgeBand: 0, width: W, height: H,
        fillColor: "#ffffff", backgroundColor: "#000000", transparentBackground: false,
        ...extra,
    }
}

function numberNode(id: string, value: number): GraphNode {
    return createGraphNode({ type: "number", x: 0, y: 0, id, params: { mode: "scalar", value } })
}

function wire(from: string, fromPort: string, to: string, toPort: string): Connection {
    return { id: `${from}->${to}:${toPort}`, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` }
}

/** The pre-fix board, runtime-shaped; `v1` marks the nodes saved at paramsVersion 1. */
function oldBoard(): { graph: Graph; v1: Map<string, Record<string, unknown>> } {
    const nodes: GraphNode[] = []
    const connections: Connection[] = []
    const v1 = new Map<string, Record<string, unknown>>()
    SHAPES.forEach((c, i) => {
        const params = shapeParams(c.shape)
        // Static values are saved; a wired param's saved value is a leftover
        // the wire overrides (0 here, so a migration that "fixes" it shows).
        params.angle = c.wire.includes("angle") ? 0 : c.angle
        params.rotation = c.wire.includes("rotation") ? 0 : c.rotation
        nodes.push(createGraphNode({ type: "sdfShape", x: 400, y: i * 300, id: c.id }))
        v1.set(c.id, params)
        if (c.wire.includes("angle")) {
            nodes.push(numberNode(`${c.id}-a`, c.angle))
            connections.push(wire(`${c.id}-a`, "out-value", c.id, "in-param-angle"))
        }
        if (c.wire.includes("rotation")) {
            nodes.push(numberNode(`${c.id}-r`, c.rotation))
            connections.push(wire(`${c.id}-r`, "out-value", c.id, "in-param-rotation"))
        }
    })
    // Tile content: an off-centre pie, so a wrong offset direction shows.
    nodes.push(createGraphNode({ type: "sdfShape", x: 0, y: 3000, id: "content",
        params: shapeParams("pie", { angle: 90, rotation: 30, size: 0.9, offsetX: 0.2 }) }))
    TILES.forEach((t, i) => {
        nodes.push(createGraphNode({ type: "tile", x: 400, y: 3000 + i * 300, id: t.id }))
        v1.set(t.id, { ...(getNodeRegistry().get("tile")!.getDefaultParams() as unknown as Record<string, unknown>), offsetX: 0, offsetY: 0 })
        connections.push(wire("content", "out-image", t.id, "in-image"))
        nodes.push(numberNode(`${t.id}-n`, t.value))
        connections.push(wire(`${t.id}-n`, "out-value", t.id, `in-param-${t.axis}`))
        // The reference: a current (v2) Tile at the negated static offset.
        nodes.push(createGraphNode({ type: "tile", x: 800, y: 3000 + i * 300, id: `${t.id}-ref`,
            params: { [t.axis]: -t.value } }))
        connections.push(wire("content", "out-image", `${t.id}-ref`, "in-image"))
    })
    return { graph: { nodes, connections }, v1 }
}

/** Saved as the old build wrote it, then opened through the production path. */
function saveAndOpen(path: string): { nodes: GraphNode[]; connections: Connection[]; warnings: string[] } {
    const { graph, v1 } = oldBoard()
    const created = createDocument(path, "Old wired board")
    if (!created.ok) throw new Error("createDocument failed")
    const doc = graphToDocumentGraph(graph)
    const nodes = doc.nodes.map(n => v1.has(n.id) ? { ...n, params: v1.get(n.id), paramsVersion: 1 } : n) as AnyDocumentNode[]
    created.value.updateGraph({ nodes, connections: doc.connections })
    created.value.save()
    created.value.close()
    const opened = openDocument(path, getNodeRegistry())
    if (!opened.ok) throw new Error("openDocument failed")
    return {
        nodes: documentNodesToGraphNodes(opened.value.document.graph.nodes),
        connections: opened.value.document.graph.connections,
        warnings: opened.value.warnings,
    }
}

function redOf(engine: NativePipelineEngine, id: string): Uint8Array {
    const out = engine.getNodeOutput(id, "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`no GPU image on ${id}`)
    const rb = magerie.gpu!.readbackTexture(out.handle.textureId)!
    const red = new Uint8Array(rb.width * rb.height)
    for (let i = 0; i < red.length; i++) red[i] = rb.data[i * 4]
    return red
}

async function run(nodes: GraphNode[], connections: Connection[]): Promise<NativePipelineEngine> {
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    engine.setGraph(nodes as unknown as ExecutableNode[], connections)
    await engine.execute()
    return engine
}

function shapeRows(engine: NativePipelineEngine): string[] {
    return SHAPES.map(c => `${c.id}: ${offBy2(legacyRender(c.shape, c.angle, c.rotation), redOf(engine, c.id))} px off`)
}

const ALL_SAME = [...SHAPES.map(c => `${c.id}: 0 px off`)]

describeIf(isGPUAvailable() && hasNativeFS(), "a wired Shape Angle / Rotation or Tile offset keeps its look (#719, #718)", () => {
    let dir = ""
    let path = ""

    beforeEach(() => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-719w-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        path = fs.join(dir, "old-wired.mage")
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    test("every wiring case renders as the old board did", async () => {
        const board = saveAndOpen(path)
        const engine = await run(board.nodes, board.connections)
        try {
            // Liveness: the old images have their shapes, and the wires really
            // drive the params (a wired case's saved value is 0, the wire not).
            expect(legacyRender("arc", 120, 40).filter(v => v > 200).length).toBeGreaterThan(300)
            expect(board.connections.filter(c => String(c.toPortId).endsWith("-in-param-angle")).length).toBe(4)
            expect(shapeRows(engine).join("; ")).toBe(ALL_SAME.join("; "))
            for (const t of TILES) {
                const got = redOf(engine, t.id), ref = redOf(engine, `${t.id}-ref`)
                // Liveness: the content is there, and the offset moves it.
                expect(ref.filter(v => v > 200).length).toBeGreaterThan(200)
                expect(`${t.id}: ${offBy2(ref, got)} px off`).toBe(`${t.id}: 0 px off`)
            }
        } finally {
            engine.dispose()
        }
    })

    test("the converters are visible, labelled Math nodes on exactly the wired params", () => {
        const board = saveAndOpen(path)
        const byId = new Map(board.nodes.map(n => [n.id, n]))
        // For each target, walk its wired ports back to the driver, listing
        // the Math labels in order.
        const chainInto = (nodeId: string, port: string): string[] => {
            const labels: string[] = []
            let c = board.connections.find(x => x.toNodeId === nodeId && x.toPortId === `${nodeId}-${port}`)
            while (c) {
                const from = byId.get(c.fromNodeId)!
                if (from.type !== "math") break
                labels.unshift(from.label ?? "")
                expect(from.hidden ?? false).toBe(false)
                c = board.connections.find(x => x.toNodeId === from.id && (x.toPortId === `${from.id}-in-param-a` || x.toPortId === `${from.id}-in-param-b`))
            }
            return labels
        }
        const got = [
            ...SHAPES.map(s => `${s.id} angle[${chainInto(s.id, "in-param-angle").join(" | ")}] rotation[${chainInto(s.id, "in-param-rotation").join(" | ")}]`),
            ...TILES.map(t => `${t.id} [${chainInto(t.id, `in-param-${t.axis}`).join(" | ")}]`),
        ]
        expect(got.join("\n")).toBe([
            "arcAngle angle[Angle fix (old board): 360 - x] rotation[]",
            "arcRot angle[] rotation[Rotation fix (old board): x + 180]",
            "arcBoth angle[Angle fix (old board): 360 - x] rotation[Rotation fix (old board): x + 180]",
            "ringAngle angle[Angle fix (old board): at most 360 | Angle fix (old board): 360 wraps to 0 | Angle fix (old board): 360 - x] rotation[]",
            "ringAngle360 angle[Angle fix (old board): at most 360 | Angle fix (old board): 360 wraps to 0 | Angle fix (old board): 360 - x] rotation[]",
            "ringRot angle[] rotation[Rotation fix (old board): x + 180]",
            "arcStatic angle[] rotation[]",
            "tileX [Offset X fix (old board): -x]",
            "tileY [Offset Y fix (old board): -x]",
        ].join("\n"))
        expect(board.warnings.some(w => w.includes("converter node"))).toBe(true)
    })

    test("a node package (paste, library drop) gets the same converters", async () => {
        const { graph, v1 } = oldBoard()
        const keep = new Set(["arcBoth", "arcBoth-a", "arcBoth-r", "content", "tileX", "tileX-n", "tileX-ref"])
        const nodes: PackagedNode[] = graph.nodes.filter(n => keep.has(n.id)).map(n => ({
            id: n.id, type: n.type, label: n.label ?? n.type, x: n.x, y: n.y,
            params: (v1.get(n.id) ?? n.params ?? {}) as Record<string, unknown>,
            paramsVersion: v1.has(n.id) ? 1 : (getNodeRegistry().get(n.type)?.paramsVersion ?? 1),
        } as PackagedNode))
        const connections = graph.connections.filter(c => keep.has(c.fromNodeId) && keep.has(c.toNodeId))
        const pkg: NodePackage = { version: NODE_PACKAGE_VERSION, kind: "fragment", label: "old", nodeCount: nodes.length, nodes, connections, assets: [] }
        const imported = importPackage(pkg)
        const id = (old: string) => imported.idMap.get(old)!
        // Liveness: the converters came in (two for arcBoth, one for tileX).
        expect(imported.nodes.filter(n => n.type === "math").length).toBe(3)
        const engine = await run(imported.nodes, imported.connections)
        try {
            expect(offBy2(legacyRender("arc", 200, 300), redOf(engine, id("arcBoth")))).toBe(0)
            expect(offBy2(redOf(engine, id("tileX-ref")), redOf(engine, id("tileX")))).toBe(0)
        } finally {
            engine.dispose()
        }
    })

    test("a wired Rotation inside a subgraph gets its converter there, with a place in the sidecar layout", () => {
        const inner = numberNode("in-r", 30)
        const arc = createGraphNode({ type: "sdfShape", x: 300, y: 0, id: "in-arc" })
        const sidecar = runtimeGraphToSubgraph({ nodes: [inner, arc], connections: [wire("in-r", "out-value", "in-arc", "in-param-rotation")] }, undefined)
        const stored = sidecar as unknown as { nodes: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>>; layout: Record<string, unknown> }
        const arcStored = stored.nodes.find(n => n.id === "in-arc")!
        arcStored.params = shapeParams("arc", { angle: 100, rotation: 0 })
        arcStored.paramsVersion = 1
        const box = { ...createGraphNode({ type: "subgraph", x: 0, y: 0, id: "box" }), subgraph: sidecar }
        const created = createDocument(path, "Old wired subgraph")
        if (!created.ok) throw new Error("createDocument failed")
        created.value.updateGraph(graphToDocumentGraph({ nodes: [box], connections: [] }))
        created.value.save()
        created.value.close()
        const opened = openDocument(path, getNodeRegistry())
        if (!opened.ok) throw new Error("openDocument failed")
        const sg = (opened.value.document.graph.nodes[0] as unknown as { subgraph: typeof stored }).subgraph
        const math = sg.nodes.filter(n => n.type === "math")
        expect(math.map(n => n.label).join(",")).toBe("Rotation fix (old board): x + 180")
        expect(sg.layout[String(math[0].id)] !== undefined).toBe(true)
        const into = sg.connections.find(c => c.toNodeId === "in-arc")!
        expect(into.fromNodeId).toBe(math[0].id)
        expect((sg.nodes.find(n => n.id === "in-arc")!.params as Record<string, unknown>).rotation).toBe(180)
    })
})
