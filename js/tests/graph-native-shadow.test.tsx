// Native graph shadow — #142 G5a acceptance.
//
// `js/src/graph-model/nativeShadow.ts` pushes the JS-side `Graph`
// into the native handle on every commit. This test pins the
// invariants that production code relies on:
//
//   1. The handle is lazily created and singleton-stable.
//   2. Schemas from `getNodeRegistry()` are pushed at handle init —
//      so validation queries can answer correctly the first time.
//   3. `syncGraphToNativeShadow(graph)` round-trips: native snapshot
//      matches the input.
//   4. Atomic replace semantics — pushing an empty graph clears.
//   5. Repeated syncs are idempotent (no leaked state from the
//      previous snapshot).
//   6. Dynamic-port nodes round-trip via the per-instance `ports`
//      override (the dynamic-port escape hatch from G0 §10).

import { describe, test, expect, beforeEach, skip, missing } from "./framework"
import {
    getRootGraphHandle,
    syncGraphToNativeShadow,
    setShadowPhantomConnections,
} from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, Connection } from "../src/graph-model"

const node = (id: string, type = "noise", x = 0, y = 0): GraphNode => ({
    id, type, x, y,
    inputs:  [{ id: "in",  name: "In",  type: "image" }],
    outputs: [{ id: "out", name: "Out", type: "image" }],
    params: {},
})

const conn = (id: string, from: string, to: string): Connection => ({
    id, fromNodeId: from, fromPortId: "out", toNodeId: to, toPortId: "in",
})

const emptyGraph: Graph = { nodes: [], connections: [] }

describe("native graph shadow (#142 G5a) — handle lifecycle", () => {
    beforeEach(() => {
        // Each test starts with a fresh root handle. Without the
        // reset, schema-registration assertions are sensitive to
        // pollution from prior tests' getNodeRegistry contents.
        _resetRootGraphHandleForTests()
    })

    test("getRootGraphHandle returns the same handle across calls", () => {
        const h1 = getRootGraphHandle()
        const h2 = getRootGraphHandle()
        expect(h1).not.toBeNull()
        expect(h2).not.toBeNull()
        expect(h1!.id).toBe(h2!.id)
    })

    test("schemas from getNodeRegistry are registered on handle creation", () => {
        const handle = getRootGraphHandle()!
        const registry = getNodeRegistry()
        const definedTypes = registry.getTypes()
        // Spot-check a few common node types if the registry has any.
        // (Test environments without a populated registry hit the
        // outer expect and skip the inner assertion.)
        expect(definedTypes.length).toBeGreaterThan(0)
        // Pick the first type with at least one output; isTimeNode
        // returns false but only fails when the schema is missing —
        // we register every type, including non-time ones, so the
        // call should succeed (return false) for every defined type.
        // Need a node in the graph to query isTimeNode; we register
        // via addNode then check.
        const sampleType = definedTypes[0]!
        handle.addNode({ id: "probe", type: sampleType, x: 0, y: 0, params: {} })
        // Should be defined (not throw); value depends on schema.
        const isTime = handle.isTimeNode("probe")
        expect(typeof isTime).toBe("boolean")
        handle.removeNode("probe")
    })
})

describe("native graph shadow (#142 G5a) — sync round-trip", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    test("empty graph clears the native shadow", () => {
        const handle = getRootGraphHandle()!
        // Seed some state first.
        syncGraphToNativeShadow({ nodes: [node("a"), node("b")], connections: [conn("c1", "a", "b")] })
        expect(handle.nodeCount()).toBe(2)
        // Clear.
        const ok = syncGraphToNativeShadow(emptyGraph)
        expect(ok).toBe(true)
        expect(handle.nodeCount()).toBe(0)
        expect(handle.connectionCount()).toBe(0)
    })

    test("sync round-trips nodes and connections in insertion order", () => {
        const handle = getRootGraphHandle()!
        const g: Graph = {
            nodes: [
                { ...node("a"), x: 10, y: 20, label: "first" },
                { ...node("b"), x: 30, y: 40 },
                { ...node("c"), x: 50, y: 60 },
            ],
            connections: [
                conn("ab", "a", "b"),
                conn("bc", "b", "c"),
            ],
        }
        expect(syncGraphToNativeShadow(g)).toBe(true)
        expect(handle.nodeCount()).toBe(3)
        expect(handle.connectionCount()).toBe(2)
        expect(handle.listNodeIds()).toEqual(["a", "b", "c"])
        expect(handle.listConnectionIds()).toEqual(["ab", "bc"])
        // Field-level: position and label flow through.
        const na = handle.getNode("a")!
        expect(na.x).toBe(10)
        expect(na.y).toBe(20)
        expect(na.label).toBe("first")
    })

    test("idempotent re-sync preserves state correctness", () => {
        const handle = getRootGraphHandle()!
        const g: Graph = { nodes: [node("a"), node("b")], connections: [conn("c1", "a", "b")] }
        syncGraphToNativeShadow(g)
        syncGraphToNativeShadow(g)  // same snapshot again
        expect(handle.nodeCount()).toBe(2)
        expect(handle.connectionCount()).toBe(1)
    })

    test("sync diff: add a node + a connection between syncs", () => {
        const handle = getRootGraphHandle()!
        syncGraphToNativeShadow({ nodes: [node("a"), node("b")], connections: [] })
        expect(handle.nodeCount()).toBe(2)
        expect(handle.connectionCount()).toBe(0)
        syncGraphToNativeShadow({
            nodes: [node("a"), node("b"), node("c")],
            connections: [conn("ab", "a", "b"), conn("bc", "b", "c")],
        })
        expect(handle.nodeCount()).toBe(3)
        expect(handle.connectionCount()).toBe(2)
    })

    test("sync diff: remove a node + cascade-remove its connections", () => {
        const handle = getRootGraphHandle()!
        syncGraphToNativeShadow({
            nodes: [node("a"), node("b"), node("c")],
            connections: [conn("ab", "a", "b"), conn("bc", "b", "c")],
        })
        expect(handle.connectionCount()).toBe(2)
        // Remove b; cascade should drop both connections.
        syncGraphToNativeShadow({ nodes: [node("a"), node("c")], connections: [] })
        expect(handle.nodeCount()).toBe(2)
        expect(handle.connectionCount()).toBe(0)
        expect(handle.hasNode("b")).toBe(false)
    })

    test("sync preserves params and ports per-instance overrides", () => {
        const handle = getRootGraphHandle()!
        const customNode: GraphNode = {
            id: "plot",
            type: "plot",
            x: 0, y: 0,
            // Dynamic-port shape (Plot adds inputs per series).
            inputs: [
                { id: "y0", name: "Y0", type: "number" },
                { id: "y1", name: "Y1", type: "number" },
            ],
            outputs: [{ id: "out", name: "Out", type: "image" }],
            params: { seriesCount: 2, color: "#ff0000" },
        }
        syncGraphToNativeShadow({ nodes: [customNode], connections: [] })
        const back = handle.getNode("plot")!
        // Params survive the JSON round-trip.
        const p = back.params as { seriesCount: number; color: string }
        expect(p.seriesCount).toBe(2)
        expect(p.color).toBe("#ff0000")
        // Per-instance ports survive too.
        const ports = back.ports as { inputs: { id: string }[]; outputs: { id: string }[] }
        expect(ports.inputs.length).toBe(2)
        expect(ports.inputs[0]!.id).toBe("y0")
        expect(ports.inputs[1]!.id).toBe("y1")
        expect(ports.outputs[0]!.id).toBe("out")
    })

    test("sync handles a connection replacement (id swap)", () => {
        const handle = getRootGraphHandle()!
        syncGraphToNativeShadow({
            nodes: [node("a"), node("b"), node("c")],
            connections: [conn("c1", "a", "c")],
        })
        expect(handle.hasConnection("c1")).toBe(true)
        // Swap to a different source via setGraph.
        syncGraphToNativeShadow({
            nodes: [node("a"), node("b"), node("c")],
            connections: [conn("c2", "b", "c")],
        })
        expect(handle.hasConnection("c1")).toBe(false)
        expect(handle.hasConnection("c2")).toBe(true)
        expect(handle.connectionCount()).toBe(1)
    })

    test("sync of an invalid snapshot (dangling endpoint) is rejected without poisoning state", () => {
        const handle = getRootGraphHandle()!
        // Seed valid state.
        syncGraphToNativeShadow({ nodes: [node("a"), node("b")], connections: [conn("c1", "a", "b")] })
        const beforeCount = handle.connectionCount()
        // Try to push a snapshot with a dangling endpoint.
        const ok = syncGraphToNativeShadow({
            nodes: [node("x")],
            connections: [conn("c2", "x", "ghost")],
        })
        expect(ok).toBe(false)
        // Prior state preserved (native SetGraph is atomic).
        expect(handle.nodeCount()).toBe(2)
        expect(handle.connectionCount()).toBe(beforeCount)
        expect(handle.hasNode("a")).toBe(true)
    })
})

describe("native graph shadow (#142 G5a) — topology and validation reach", () => {
    beforeEach(() => { _resetRootGraphHandleForTests() })

    test("topology queries (downstream/upstream) work against a synced graph", () => {
        const handle = getRootGraphHandle()!
        syncGraphToNativeShadow({
            nodes: [node("a"), node("b"), node("c"), node("d")],
            connections: [conn("ab", "a", "b"), conn("bc", "b", "c"), conn("cd", "c", "d")],
        })
        expect(handle.downstreamNodes("a", true).sort()).toEqual(["b", "c", "d"])
        expect(handle.upstreamNodes("d", true).sort()).toEqual(["a", "b", "c"])
    })

    test("validation against the shadow: cycle detection sees the synced topology", () => {
        const handle = getRootGraphHandle()!
        syncGraphToNativeShadow({
            nodes: [node("a"), node("b")],
            connections: [conn("c1", "a", "b")],
        })
        expect(handle.wouldCreateCycle("b", "a")).toBe(true)
        expect(handle.wouldCreateCycle("a", "b")).toBe(false)
    })
})

describe("native graph shadow — phantom-connection registry (#266)", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    test("registered phantoms survive a non-pipeline push (history commit shape)", () => {
        const handle = getRootGraphHandle()!
        setShadowPhantomConnections([conn("_phantom:inst1", "src", "inst1")])
        // History pushes the React graph, which never contains phantoms.
        expect(syncGraphToNativeShadow({
            nodes: [node("src"), node("inst1")],
            connections: [],
        })).toBe(true)
        expect(handle.listConnectionIds()).toEqual(["_phantom:inst1"])
        // Dirty propagation through the phantom keeps working: the
        // instance is downstream of its source.
        expect(handle.downstreamNodes("src", true)).toEqual(["inst1"])
    })

    test("phantom with a missing endpoint is dropped from the push, not rejected", () => {
        const handle = getRootGraphHandle()!
        setShadowPhantomConnections([conn("_phantom:inst1", "src", "inst1")])
        // Undo past the instance's creation: snapshot has only the source.
        expect(syncGraphToNativeShadow({
            nodes: [node("src")],
            connections: [],
        })).toBe(true)
        expect(handle.nodeCount()).toBe(1)
        expect(handle.connectionCount()).toBe(0)
    })

    test("pipeline pushes that already contain the phantom do not double-add", () => {
        const handle = getRootGraphHandle()!
        setShadowPhantomConnections([conn("_phantom:inst1", "src", "inst1")])
        expect(syncGraphToNativeShadow({
            nodes: [node("src"), node("inst1")],
            connections: [conn("_phantom:inst1", "src", "inst1")],
        })).toBe(true)
        expect(handle.connectionCount()).toBe(1)
    })

    test("clearing the registry stops merging (instance removed)", () => {
        const handle = getRootGraphHandle()!
        setShadowPhantomConnections([conn("_phantom:inst1", "src", "inst1")])
        syncGraphToNativeShadow({ nodes: [node("src"), node("inst1")], connections: [] })
        setShadowPhantomConnections([])
        syncGraphToNativeShadow({ nodes: [node("src"), node("inst1")], connections: [] })
        expect(handle.connectionCount()).toBe(0)
    })
})

describe("native graph shadow — imageArray type isolation (P3 field bug)", () => {
    beforeEach(() => { _resetRootGraphHandleForTests() })

    test("canConnect isolates video vs imageArray on real flipbook/frameBaker ports", () => {
        const handle = getRootGraphHandle()!
        const fb = createGraphNode({ type: "flipbook", id: "fbv", x: 0, y: 0 })
        const baker = createGraphNode({ type: "frameBaker", id: "bkv", x: 300, y: 0 })
        const monitor = createGraphNode({ type: "videoMonitor", id: "mon", x: 600, y: 0 })
        syncGraphToNativeShadow({ nodes: [fb, baker, monitor], connections: [] })

        // Correct wire: frames -> frames.
        expect(handle.canConnect("fbv", "fbv-out-frames", "bkv", "bkv-in-frames").ok).toBe(true)
        // Field bug: the video output must NOT connect to an imageArray input.
        expect(handle.canConnect("fbv", "fbv-out-video", "bkv", "bkv-in-frames").ok).toBe(false)
        // And the imageArray output must NOT connect to a video input.
        expect(handle.canConnect("fbv", "fbv-out-frames", "mon", "mon-in-video").ok).toBe(false)
        // Sanity: video -> video stays fine.
        expect(handle.canConnect("fbv", "fbv-out-video", "mon", "mon-in-video").ok).toBe(true)
    })
})

// Field repro (2026-08-03): GIF-created flipbook graph rejected
//
// Field log: after dropping a GIF (flipbook ingestion), EVERY subsequent
// syncGraphToNativeShadow push was rejected ("native rejected setGraph"),
// leaving the native shadow stale — downstream, the pipeline dispatched
// the AI generator without its wired image (in-image=null -> text-only
// generation). This suite replays the field sequence step by step against
// the real native handle to pin which push fails and why.

import { tryCreateFlipbookFromAnimatedImage } from "../src/node-graph"

function fieldGif(): ArrayBuffer {
    // Minimal 2-frame 1x1 GIF (100ms / 200ms delays) — same fixture shape
    // as flipbook-node.test.tsx.
    const bytes = [
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
        0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
        0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF,
        0x21, 0xFF, 0x0B, 0x4E, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2E, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
        0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00,
        0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
        0x02, 0x02, 0x44, 0x01, 0x00,
        0x21, 0xF9, 0x04, 0x00, 0x14, 0x00, 0x00, 0x00,
        0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
        0x02, 0x02, 0x4C, 0x01, 0x00,
        0x3B,
    ]
    return new Uint8Array(bytes).buffer
}

// Entry point is a GIF-drop -> flipbook ingestion (ImageIO on the Mac, WIC on
// Windows, #518).
describe("native graph shadow — field repro: GIF flipbook graph (2026-08-03)", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    test("every push of the field sequence is accepted by native", () => {
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        if (!gpu?.decodeAnimatedImage) return skip(missing("gpu"))

        // 1. GIF drop -> flipbook node.
        const fb = tryCreateFlipbookFromAnimatedImage(fieldGif(), 100, 100)
        expect(!!fb).toBe(true)
        if (!fb) return
        expect(syncGraphToNativeShadow({ nodes: [fb], connections: [] })).toBe(true)

        // 2. Drag the video port out -> Monitor node + wire (2 nodes, 1 conn —
        //    the first rejected push in the field log).
        const mon = createGraphNode({ type: "videoMonitor", x: 500, y: 100 })
        const c1: Connection = {
            id: "c-fb-mon",
            fromNodeId: fb.id, fromPortId: `${fb.id}-out-video`,
            toNodeId: mon.id, toPortId: `${mon.id}-in-video`,
        }
        expect(syncGraphToNativeShadow({ nodes: [fb, mon], connections: [c1] })).toBe(true)

        // 3. A filter joins (3 nodes, 1 conn).
        const gen = createGraphNode({ type: "blur", x: 900, y: 100 })
        expect(syncGraphToNativeShadow({ nodes: [fb, mon, gen], connections: [c1] })).toBe(true)

        // 4. Extracted-frame image node wired into the filter (the user's
        //    sketch source), 4 nodes 2 conns.
        const img = createGraphNode({ type: "image", x: 500, y: 400 })
        const c2: Connection = {
            id: "c-img-gen",
            fromNodeId: img.id, fromPortId: `${img.id}-out-image`,
            toNodeId: gen.id, toPortId: `${gen.id}-in-image`,
        }
        expect(syncGraphToNativeShadow({ nodes: [fb, mon, gen, img], connections: [c1, c2] })).toBe(true)
    })
})

// The pipeline's incremental pushes keep the board's view (#1126). Its node
// list owns topology and params; it never hears of a move, a resize or a
// rename, and its pushes wrote the old ones back into native until the next
// board commit: a take recorded the drag undone.

import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import { createDocument, openDocumentForEdit } from "../src/document"
import { graphToDocumentGraph } from "../src/node-graph"

describe("native graph shadow: the pipeline's pushes keep the board's view (#1126)", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    const exec = (n: GraphNode) => ({ ...n, params: n.params ?? {} } as ExecutableNode)
    const a = node("a", "noise", 0, 0)
    const moved: GraphNode = { ...a, x: 260, y: 40, width: 300, height: 220, rotation: 15, label: "Moved", minimal: true }

    /** The board's sequence: the pipeline has the board, the board commits
     *  a move, a resize, a rename and a flag (its own push), then a drop
     *  adds a node through the pipeline. */
    function moveThenAdd(engine: NativePipelineEngine): void {
        engine.setGraph([exec(a)], [])
        expect(syncGraphToNativeShadow({ nodes: [moved], connections: [] })).toBe(true)
        engine.addNode(exec(node("b", "noise", 500, 500)))
    }

    const view = (id: string) => {
        const n = getRootGraphHandle()!.getNode(id)!
        return [n.x, n.y, n.width, n.height, n.rotation, n.label, n.minimal]
    }

    test("a move, a resize and a rename hold through the pipeline's next add and remove; the added node takes its own", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            moveThenAdd(engine)
            expect(view("a")).toEqual([260, 40, 300, 220, 15, "Moved", true])
            expect(getRootGraphHandle()!.getNode("b")!.x).toBe(500)
            engine.removeNode("b")
            expect(view("a")).toEqual([260, 40, 300, 220, 15, "Moved", true])
            // The pipeline's own setGraph is handed the board's nodes: it
            // writes their view.
            engine.setGraph([exec({ ...a, x: 7 })], [])
            expect(getRootGraphHandle()!.getNode("a")!.x).toBe(7)
        } finally {
            engine.dispose()
        }
    })

    test("a take records the move and the add, and no move back", () => {
        const rec = magerie.record!
        const dir = magerie.fs.join(magerie.fs.processCacheDir("shadow-view"), `case-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const board = magerie.fs.join(dir, "Board.mage")
        const created = createDocument(board, "Board")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            expect(rec.start({ path: magerie.fs.join(dir, "writing.mgr"), cloneFrom: board, saveBeside: magerie.fs.join(dir, "Board take") }).ok).toBe(true)
            moveThenAdd(engine)
            rec.stop("call")
            const take = rec._finishEndingForTests!()!
            const read = rec.rows(take.path, "deltas")
            if (!read.ok) throw new Error(read.error)
            const deltas = read.rows as unknown as { k: string; node?: string; x?: number }[]
            // Liveness: the board's move and the drop's add are in the take.
            expect(deltas.some((d) => d.k === "nodeMoved" && d.node === "a" && d.x === 260)).toBe(true)
            expect(deltas.some((d) => d.k === "nodeAdded" && d.node === "b")).toBe(true)
            // The claim: nothing moved it back.
            const moves = deltas.filter((d) => d.k === "nodeMoved" && d.node === "a").map((d) => d.x)
            expect(moves[moves.length - 1]).toBe(260)
            expect(moves.includes(0)).toBe(false)
        } finally {
            engine.dispose()
            if (rec.isRecording()) rec.stop("call")
            rec._finishEndingForTests?.()
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("a board saved after it holds the moved place (the save writes the board's state, not native's)", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const dir = magerie.fs.join(magerie.fs.processCacheDir("shadow-view"), `save-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        try {
            moveThenAdd(engine)
            const path = magerie.fs.join(dir, "Saved.mage")
            const created = createDocument(path, "Saved")
            if (!created.ok) throw new Error(created.error.message)
            created.value.updateGraph(graphToDocumentGraph({ nodes: [moved, node("b", "noise", 500, 500)], connections: [] }))
            expect(created.value.save().ok).toBe(true)
            created.value.close()
            const opened = openDocumentForEdit(path, getNodeRegistry())
            if (!opened.ok) throw new Error(opened.error.message)
            const saved = opened.value.document.graph.nodes.find((n) => n.id === "a") as unknown as { x: number; y: number }
            opened.value.close()
            expect([saved.x, saved.y]).toEqual([260, 40])
            // Native agrees with what was saved.
            expect(view("a").slice(0, 2)).toEqual([260, 40])
        } finally {
            engine.dispose()
            magerie.fs.deleteRecursive(dir)
        }
    })
})
