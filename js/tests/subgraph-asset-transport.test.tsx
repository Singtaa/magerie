// Asset bytes travel with nodes moved between documents (#707).
//
// A node names its document's blobs by `assets/<id>` strings: an Image
// node's assetRef, a subgraph interior's params, and a subgraph's own Action
// Bar (a User Library brush slot's snapshot keeps its shape and grain there,
// #273). Those strings mean nothing in another document. Every path that
// moves nodes between documents has to carry the bytes, and they share one
// walker (document/assetRefWalk.ts) so a new kind of ref can't be missed by
// one path and not another.
//
//   1. Copy, then paste into a different document (File > Open in place
//      keeps the in-memory clipboard; the source document is closed by
//      then). Pinned with an unpainted imported Image node and a subgraph
//      whose interior and bar both hold refs.
//   2. A same-document paste keeps its refs (no duplicate blobs).
//   3. A User Library subgraph drop carries its bar's textures
//      (cloneSubgraphPortable), and Make Unique on a clip's signal graph
//      keeps its interior refs resolvable (an in-document copy).

import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, stubNative, primaryModifier } from "./framework"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { hasArchive, createDocument, runtimeGraphToSubgraph, type DocumentHandle } from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { createGraphNode, applyGraphAction } from "../src/node-graph"
import { cloneSubgraphPortable } from "../src/cloning"
import type { ActionBarData, BrushSlot } from "../src/action-bar"
import { ACTION_BAR_SLOT_COUNT } from "../src/action-bar"
import type { GraphNode } from "../src/graph-model"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

const CMD = primaryModifier()
const PHOTO = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]
const INNER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]
const SHAPE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9]

const bytesOf = (b: ArrayBuffer | null): number[] | null => (b ? Array.from(new Uint8Array(b)) : null)

/** The bytes an `assets/<id>` ref names in `handle`, or null. */
function resolve(handle: DocumentHandle, ref: unknown): number[] | null {
    if (typeof ref !== "string" || !ref.startsWith("assets/")) return null
    return bytesOf(handle.readAsset(ref.slice("assets/".length)))
}

function barWithSnapshot(shapeRef: string): ActionBarData {
    const slots: (BrushSlot | null)[] = new Array(ACTION_BAR_SLOT_COUNT).fill(null)
    slots[2] = {
        kind: "brush",
        assetRef: { kind: "userLib", libId: "inks", id: "brush-1" },
        snapshot: { label: "Wet Ink", params: { spacing: 0.07 }, shape: shapeRef },
    }
    return { slots }
}

/** A subgraph wrapper whose interior Image and whose bar's brush snapshot
 *  both name blobs. */
function subgraphWithRefs(id: string, innerRef: string, shapeRef: string): GraphNode {
    const inner = createGraphNode({ type: "image", x: 0, y: 0, label: "Inner" })
    inner.params = { ...(inner.params as Record<string, unknown>), assetRef: innerRef }
    const wrapper = createGraphNode({ type: "subgraph", x: 100, y: 100, label: "Inks" })
    wrapper.id = id
    ;(wrapper as GraphNode & { subgraph?: unknown }).subgraph =
        runtimeGraphToSubgraph({ nodes: [inner], connections: [] }, barWithSnapshot(shapeRef))
    return wrapper
}

interface StoredSidecar {
    nodes: Array<{ params?: Record<string, unknown> }>
    actionBar?: ActionBarData
}

describeIf(hasArchive() && hasNativeFS(), "nodes copied into another document bring their bytes (#707)", () => {
    let root = ""
    let actions: NodeGraphAction[] = []
    const open: DocumentHandle[] = []

    beforeEach(() => {
        const fs = getFS()
        root = fs.join(fs.tempDir, `magerie-707-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(root)
        actions = []
        // Copy writes "" to the OS clipboard; a fixed count keeps the
        // in-memory package the paste source, as in the app.
        stubNative(magerie, "getClipboardChangeCount", () => 707)
    })
    afterEach(async () => {
        for (const h of open.splice(0)) { try { h.close() } catch { /* already closed */ } }
        await getFS().deleteRecursive(root)
    })

    function newDoc(name: string): DocumentHandle {
        const created = createDocument(getFS().join(root, `${name}.mage`), name)
        if (!created.ok) throw new Error(created.error.message)
        open.push(created.value)
        return created.value
    }

    function mountBoard(handle: DocumentHandle, graph: Graph): void {
        mountTestHarness(
            <DocumentProvider handle={handle}>
                <NodeGraphWithProviders initialGraph={graph} onAction={a => actions.push(a)} />
            </DocumentProvider>,
        )
        magerie.flushLayout()
        advanceFrames(2)
    }

    function key(k: "c" | "v"): void {
        const code = k === "c" ? "KeyC" : "KeyV"
        magerie.injectKeyboardEvent("down", k, code, CMD)
        magerie.injectKeyboardEvent("up", k, code, CMD)
        flushAll()
        advanceFrames(2)
    }

    /** The node the last paste added (liveness: exactly one). */
    function pasted(): GraphNode {
        const added = actions.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode")
        expect(added.length).toBe(1)
        return added[0].node
    }

    test("an imported image pasted into another document keeps its pixels' bytes", () => {
        const a = newDoc("a")
        expect(a.writeAsset("photo.png", "importedImage", new Uint8Array(PHOTO).buffer)).toBe(true)
        const img = createGraphNode({ type: "image", x: 0, y: 0, label: "Photo" })
        img.id = "photo"
        img.params = { ...(img.params as Record<string, unknown>), assetRef: "assets/photo.png" }
        mountBoard(a, { nodes: [img], connections: [] })
        expect(selectNode("photo")).toBe(true)
        key("c")

        // File > Open in place: the next document, the first one closed.
        const b = newDoc("b")
        mountBoard(b, { nodes: [], connections: [] })
        a.close()
        actions = []
        key("v")

        const node = pasted()
        const ref = (node.params as { assetRef?: string }).assetRef
        expect(resolve(b, ref)).toEqual(PHOTO)
    })

    test("a subgraph pasted into another document keeps its interior's and its bar's bytes", () => {
        const a = newDoc("a")
        a.writeAsset("inner.png", "importedImage", new Uint8Array(INNER).buffer)
        a.writeAsset("shape.png", "importedImage", new Uint8Array(SHAPE).buffer)
        mountBoard(a, { nodes: [subgraphWithRefs("inks", "assets/inner.png", "assets/shape.png")], connections: [] })
        expect(selectNode("inks")).toBe(true)
        key("c")

        const b = newDoc("b")
        mountBoard(b, { nodes: [], connections: [] })
        a.close()
        actions = []
        key("v")

        const sidecar = (pasted() as GraphNode & { subgraph?: StoredSidecar }).subgraph!
        expect(resolve(b, sidecar.nodes[0].params?.assetRef)).toEqual(INNER)
        const slot = sidecar.actionBar!.slots[2] as BrushSlot
        expect(resolve(b, slot.snapshot!.shape)).toEqual(SHAPE)
        // The slot's identity is not an asset: it stays the library ref.
        expect(slot.assetRef).toEqual({ kind: "userLib", libId: "inks", id: "brush-1" })
    })

    test("a paste into the same document keeps its refs (no copies)", () => {
        const a = newDoc("a")
        a.writeAsset("inner.png", "importedImage", new Uint8Array(INNER).buffer)
        a.writeAsset("shape.png", "importedImage", new Uint8Array(SHAPE).buffer)
        mountBoard(a, { nodes: [subgraphWithRefs("inks", "assets/inner.png", "assets/shape.png")], connections: [] })
        const before = a.document.assets.length
        expect(selectNode("inks")).toBe(true)
        key("c")
        actions = []
        key("v")

        const sidecar = (pasted() as GraphNode & { subgraph?: StoredSidecar }).subgraph!
        expect(sidecar.nodes[0].params?.assetRef).toBe("assets/inner.png")
        expect((sidecar.actionBar!.slots[2] as BrushSlot).snapshot!.shape).toBe("assets/shape.png")
        expect(a.document.assets.length).toBe(before)
    })
})

describe("subgraph clones carry their bar's refs (#707)", () => {
    test("a User Library subgraph drop queues its bar's textures and rewrites them", () => {
        const source = subgraphWithRefs("lib-sg", "assets/inner.png", "assets/shape.png")
        const { node, assetTransfers } = cloneSubgraphPortable(source, { createNode: createGraphNode })
        const sidecar = (node as GraphNode & { subgraph?: StoredSidecar }).subgraph!
        const shape = (sidecar.actionBar!.slots[2] as BrushSlot).snapshot!.shape!
        expect(shape.startsWith("assets/")).toBe(true)
        expect(shape).not.toBe("assets/shape.png")
        const forShape = assetTransfers.find(t => `assets/${t.destAssetId}` === shape)
        expect(forShape?.sourceAssetId).toBe("shape.png")
        // The interior still travels the same way.
        expect(assetTransfers.map(t => t.sourceAssetId).sort()).toEqual(["inner.png", "shape.png"])
        // The slot's library identity is untouched.
        expect((sidecar.actionBar!.slots[2] as BrushSlot).assetRef).toEqual({ kind: "userLib", libId: "inks", id: "brush-1" })
    })

    test("Make Unique on a clip's signal graph keeps its interior refs resolvable", () => {
        const sg = subgraphWithRefs("sig", "assets/inner.png", "assets/shape.png")
        const timeline = createGraphNode({ type: "videoTimeline", x: 0, y: 0 })
        timeline.params = {
            ...(timeline.params as Record<string, unknown>),
            tracks: [{ id: "t1", clips: [{ id: "clip-1", signalGraph: { ref: "sig" } }] }],
        }
        const graph: Graph = { nodes: [timeline, sg], connections: [] }
        const next = applyGraphAction(graph, { type: "makeClipSignalGraphUnique", nodeId: timeline.id, clipId: "clip-1" } as never)
        const copy = next.nodes.find(n => n.type === "subgraph" && n.id !== "sig")
        expect(copy).toBeTruthy()
        const sidecar = (copy as GraphNode & { subgraph?: StoredSidecar }).subgraph!
        // Same document: the copy names the blobs that exist, not fresh ids
        // nobody wrote.
        expect(sidecar.nodes[0].params?.assetRef).toBe("assets/inner.png")
        expect((sidecar.actionBar!.slots[2] as BrushSlot).snapshot!.shape).toBe("assets/shape.png")
    })
})
