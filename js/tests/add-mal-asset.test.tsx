// buildAddMalAssetPayload — pure unit tests for the Omni Assets click handler.
//
// Covers each of the three branches (brush / image / subgraph) and the
// no-doc-handle mal-rewrite fallback. The helper is fully pure — no
// React, no GPU, no DocumentHandle — so we can stub a tiny LibraryRegistry
// in-process and assert on the returned payload shape.

import { describe, test, expect } from "./framework"
import { buildAddMalAssetPayload } from "../src/node-graph/addMalAsset"
import type { AddMalAssetAction } from "../src/node-graph/addMalAsset"
import { NODE_WIDTH, NODE_HEIGHT } from "../src/node-graph"
import type { LibraryRegistry } from "../src/library"
import type { GraphNode, Connection } from "../src/graph-model"

// Test fixtures

function brushNode(id: string, params: Record<string, unknown> = {}): GraphNode {
    return {
        id,
        type: "brush",
        x: 0,
        y: 0,
        label: "Charcoal",
        inputs: [
            { id: `${id}-in-shape`, name: "Shape", type: "image" },
            { id: `${id}-in-grain`, name: "Grain", type: "image" },
        ],
        outputs: [],
        params,
    } as GraphNode
}

function imageNode(id: string, assetRef: string): GraphNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: "Image",
        inputs: [{ id: `${id}-in-image`, name: "Image", type: "image" }],
        outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { assetRef, canvasWidth: 1024, canvasHeight: 1024 } as never,
    } as GraphNode
}

function subgraphNode(id: string, params: Record<string, unknown> = {}): GraphNode {
    return {
        id,
        type: "subgraph",
        x: 0,
        y: 0,
        label: "Filter Pipeline",
        inputs: [],
        outputs: [],
        params,
    } as GraphNode
}

function fakeRegistry(opts: {
    nodes: GraphNode[]
    connections?: Connection[]
}): LibraryRegistry {
    const byId = new Map(opts.nodes.map(n => [n.id, n]))
    return {
        sourcePath: "/fixture/library.mage",
        list: () => [],
        listByType: () => [],
        getMeta: () => null,
        getNode: (id) => byId.get(id) ?? null,
        getAllBrushes: () => [],
        getAllNodes: () => opts.nodes,
        getAllConnections: () => opts.connections ?? [],
        readBlob: () => null,
        extractBlobToTemp: () => null,
        getBrushShapePath: () => null,
        getBrushGrainPath: () => null,
        has: (id) => byId.has(id),
        close: () => { /* no-op */ },
    }
}

// brush

describe("buildAddMalAssetPayload — brush branch", () => {
    test("MAL: clones the brush, instances its Shape/Grain Image deps", () => {
        const brush = brushNode("brush-src", {
            sizeMin: 0.4, sizeMax: 0.9,
            previewThumbnail: "assets/thumb-brush-src.png",
        })
        const shape = imageNode("shape-img", "assets/import-shape.jpg")
        const grain = imageNode("grain-img", "assets/import-grain.jpg")
        const connShape: Connection = {
            id: "conn-shape",
            fromNodeId: "shape-img", fromPortId: "shape-img-out-image",
            toNodeId: "brush-src", toPortId: "brush-src-in-shape",
        }
        const connGrain: Connection = {
            id: "conn-grain",
            fromNodeId: "grain-img", fromPortId: "grain-img-out-image",
            toNodeId: "brush-src", toPortId: "brush-src-in-grain",
        }
        const registry = fakeRegistry({ nodes: [brush, shape, grain], connections: [connShape, connGrain] })

        const action: AddMalAssetAction = {
            type: "addAsset",
            assetType: "brush",
            ref: { kind: "mal", id: "brush-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 100, y: 100 },
            hasDocHandle: true,
            registry,
        })
        expect(result).not.toBe(null)
        if (!result) return

        // Brush + 2 Image deps.
        expect(result.nodes.length).toBe(3)
        const newBrush = result.nodes[0]
        expect(newBrush.type).toBe("brush")
        // The Brush node is CLONED: fresh id, no library back-ref, so it stays
        // fully local + editable + rewireable.
        expect(newBrush.id).not.toBe("brush-src")
        expect(newBrush.instanceOf).toBeUndefined()
        // Params are a local editable copy; the thumbnail is cloned into the
        // dest blobstore (embedded `assets/<id>`), not referenced from MAL.
        expect((newBrush.params as { sizeMin?: number }).sizeMin).toBe(0.4)
        const thumb = (newBrush.params as { previewThumbnail?: string }).previewThumbnail
        expect(thumb?.startsWith("assets/")).toBe(true)
        expect(thumb?.startsWith("mal:")).toBe(false)

        // Both connections rebuilt onto the clone's ports.
        expect(result.connections.length).toBe(2)
        expect(result.connections.every(c => c.toNodeId === newBrush.id)).toBe(true)

        // Each Image dep is INSTANCED: back-refs its MAL source node + points
        // its assetRef at the MAL blob — never embedded, never copied.
        const deps = result.nodes.slice(1)
        for (const dep of deps) {
            expect(dep.type).toBe("image")
            expect(dep.instanceOf?.startsWith("mal:")).toBe(true)
            expect((dep.params as { assetRef?: string }).assetRef?.startsWith("mal:")).toBe(true)
        }
        const shapeDep = deps.find(n => n.instanceOf === "mal:shape-img")
        const grainDep = deps.find(n => n.instanceOf === "mal:grain-img")
        expect(shapeDep).toBeTruthy()
        expect(grainDep).toBeTruthy()
        expect((shapeDep!.params as { assetRef?: string }).assetRef).toBe("mal:import-shape.jpg")
        expect((grainDep!.params as { assetRef?: string }).assetRef).toBe("mal:import-grain.jpg")

        // Only the brush's own thumbnail is copied; the dep textures reference
        // MAL, so they aren't in the transfer list.
        expect(result.assetWrites.length).toBe(1)
        expect(result.assetWrites[0].type).toBe("thumbnail")
    })

    test("MAL: dep instancing holds with no doc handle (thumbnail rewrites to mal:)", () => {
        const brush = brushNode("brush-src", { previewThumbnail: "assets/thumb.png" })
        const shape = imageNode("shape-img", "assets/shape.jpg")
        const conn: Connection = {
            id: "c", fromNodeId: "shape-img", fromPortId: "shape-img-out-image",
            toNodeId: "brush-src", toPortId: "brush-src-in-shape",
        }
        const registry = fakeRegistry({ nodes: [brush, shape], connections: [conn] })
        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "brush",
            ref: { kind: "mal", id: "brush-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: false, registry,
        })
        if (!result) throw new Error("payload was null")
        // No doc handle → nothing to embed; the cloned thumbnail's ref is
        // rewritten to point back at MAL. The dep stays a mal: instance either
        // way (its texture already references the library).
        expect(result.assetWrites.length).toBe(0)
        expect(result.nodes[0].instanceOf).toBeUndefined()
        expect((result.nodes[0].params as { previewThumbnail?: string }).previewThumbnail).toBe("mal:thumb.png")
        expect(result.nodes[1].instanceOf).toBe("mal:shape-img")
        expect((result.nodes[1].params as { assetRef?: string }).assetRef).toBe("mal:shape.jpg")
    })

    test("userLib: clones the brush + deps (no instanceOf, embedded refs, byte copies queued)", () => {
        const brush = brushNode("brush-src", {
            previewThumbnail: "assets/thumb-brush-src.png",
        })
        const shape = imageNode("shape-img", "assets/import-shape.jpg")
        const conn: Connection = {
            id: "conn-shape",
            fromNodeId: "shape-img", fromPortId: "shape-img-out-image",
            toNodeId: "brush-src", toPortId: "brush-src-in-shape",
        }
        const registry = fakeRegistry({ nodes: [brush, shape], connections: [conn] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "brush",
            ref: { kind: "userLib", libId: "oils", id: "brush-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 100, y: 100 },
            hasDocHandle: true,
            registry,
        })
        if (!result) throw new Error("payload was null")

        // Brush + shape clone.
        expect(result.nodes.length).toBe(2)
        const cloneBrush = result.nodes[0]
        const cloneShape = result.nodes[1]
        expect(cloneBrush.type).toBe("brush")
        expect(cloneBrush.id).not.toBe("brush-src")
        // Clone detaches from the library — no back-ref on brush or deps.
        expect(cloneBrush.instanceOf).toBeUndefined()
        expect(cloneShape.instanceOf).toBeUndefined()
        // Connection rebuilt to point at the clone's ports.
        expect(result.connections.length).toBe(1)
        expect(result.connections[0].toNodeId).toBe(cloneBrush.id)
        // Asset writes carry both the thumbnail and the shape image.
        expect(result.assetWrites.length).toBe(2)
        const types = result.assetWrites.map(w => w.type).sort()
        expect(types).toEqual(["importedImage", "thumbnail"])
        // Cloned refs point at the dest blobstore (`assets/<id>`), not the
        // library, and no `userLib:` ref leaks into the self-contained clone.
        const newAssetRef = (cloneShape.params as { assetRef?: string }).assetRef
        expect(newAssetRef?.startsWith("assets/")).toBe(true)
        expect(newAssetRef?.startsWith("mal:")).toBe(false)
        expect(JSON.stringify(result.nodes).includes("userLib:")).toBe(false)
    })

    test("centers the dropped brush on the drop point (top-left adjustment)", () => {
        const brush = brushNode("brush-src")
        const registry = fakeRegistry({ nodes: [brush] })
        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "brush",
            ref: { kind: "mal", id: "brush-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 200, y: 100 },
            hasDocHandle: true,
            registry,
        })
        if (!result) throw new Error("payload was null")
        const instBrush = result.nodes[0]
        const w = instBrush.width ?? NODE_WIDTH
        const h = instBrush.height ?? NODE_HEIGHT
        // x/y are recentered: cloneBrushWithDeps places at (200,100) as
        // top-left; payload builder shifts back by -w/2, -h/2 so the
        // brush ends up centered on the drop point.
        expect(instBrush.x).toBe(200 - w / 2)
        expect(instBrush.y).toBe(100 - h / 2)
    })
})

// image

describe("buildAddMalAssetPayload — image branch", () => {
    test("userLib: clones (no instanceOf, queues asset write, embedded ref into dest doc)", () => {
        const img = imageNode("img-src", "assets/photo.jpg")
        ;(img.params as { canvasWidth: number; canvasHeight: number }).canvasWidth = 800
        ;(img.params as { canvasWidth: number; canvasHeight: number }).canvasHeight = 600
        const registry = fakeRegistry({ nodes: [img] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "image",
            ref: { kind: "userLib", libId: "oil-paints", id: "img-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 },
            hasDocHandle: true,
            registry,
        })
        if (!result) throw new Error("payload was null")
        expect(result.nodes.length).toBe(1)
        const instance = result.nodes[0]
        expect(instance.type).toBe("image")
        // userLib drops clone fully — no instanceOf back at the library.
        expect(instance.instanceOf).toBeUndefined()

        // assetRef points at a fresh `assets/<id>` in the dest doc; the
        // host will copy bytes for the queued transfer.
        const params = instance.params as { assetRef?: string; canvasWidth?: number; canvasHeight?: number }
        expect(params.assetRef?.startsWith("assets/")).toBe(true)
        expect(params.assetRef).not.toBe("assets/photo.jpg")
        expect(params.canvasWidth).toBe(800)
        expect(params.canvasHeight).toBe(600)

        expect(result.assetWrites.length).toBe(1)
        expect(result.assetWrites[0].sourceAssetId).toBe("photo.jpg")
        expect(result.assetWrites[0].type).toBe("importedImage")
        expect(`assets/${result.assetWrites[0].destAssetId}`).toBe(params.assetRef)
    })

    test("userLib: image with cross-doc mal: ref passes the ref through unchanged", () => {
        // The user library hosts an image whose own assetRef points
        // at MAL (legitimate cross-doc ref). Cloning to the user doc
        // should preserve that — the ref is already portable.
        const img = imageNode("img-src", "mal:texture.png")
        const registry = fakeRegistry({ nodes: [img] })
        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "image",
            ref: { kind: "userLib", libId: "lib", id: "img-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")
        expect((result.nodes[0].params as { assetRef?: string }).assetRef).toBe("mal:texture.png")
        expect(result.assetWrites.length).toBe(0)
    })

    test("creates a single Image instance with mal-pointing assetRef + instanceOf", () => {
        const img = imageNode("img-src", "assets/photo.jpg")
        ;(img.params as { canvasWidth: number; canvasHeight: number }).canvasWidth = 800
        ;(img.params as { canvasWidth: number; canvasHeight: number }).canvasHeight = 600
        const registry = fakeRegistry({ nodes: [img] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "image",
            ref: { kind: "mal", id: "img-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 },
            hasDocHandle: true,
            registry,
        })
        if (!result) throw new Error("payload was null")
        expect(result.nodes.length).toBe(1)
        const instance = result.nodes[0]
        expect(instance.type).toBe("image")
        expect(instance.instanceOf).toBe("mal:img-src")

        const params = instance.params as { assetRef?: string; canvasWidth?: number; canvasHeight?: number }
        expect(params.assetRef).toBe("mal:photo.jpg")
        // Source's canvas dimensions carry over.
        expect(params.canvasWidth).toBe(800)
        expect(params.canvasHeight).toBe(600)

        // No connections, no asset writes — pure instance, lazy-loads from library.
        expect(result.connections.length).toBe(0)
        expect(result.assetWrites.length).toBe(0)
    })
})

// subgraph

describe("buildAddMalAssetPayload — subgraph branch", () => {
    test("MAL: clones too, never an instance (another document's Subgraph has no inside to run, #880)", () => {
        const inner: GraphNode = {
            id: "inner-noise", type: "noise", x: 0, y: 0, label: "Noise",
            inputs: [], outputs: [], params: { seed: 3 } as never,
        } as GraphNode
        const sg = subgraphNode("sg-mal", { portSlots: [], assetSlots: [] })
        ;(sg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = { nodes: [inner], connections: [] }
        const result = buildAddMalAssetPayload(
            { type: "addAsset", assetType: "subgraph", ref: { kind: "mal", id: "sg-mal" } },
            { world: { x: 0, y: 0 }, hasDocHandle: true, registry: fakeRegistry({ nodes: [sg] }) },
        )
        if (!result) throw new Error("payload was null")
        const node = result.nodes[0] as GraphNode & { subgraph?: { nodes?: GraphNode[] } }
        expect(node.type).toBe("subgraph")
        expect(node.instanceOf).toBeUndefined()
        // Its own inside, with fresh ids, carrying the library's params.
        expect(node.subgraph?.nodes?.length).toBe(1)
        expect(node.subgraph?.nodes?.[0].id).not.toBe("inner-noise")
        expect((node.subgraph?.nodes?.[0].params as { seed?: number } | undefined)?.seed).toBe(3)
    })

    test("userLib: deep-clones interior, walks for embedded refs, drops instanceOf", () => {
        // Build a userLib subgraph whose interior contains an Image
        // node with an embedded `assets/<id>` ref, a brush node with
        // an embedded `previewThumbnail`, and a node with a cross-doc
        // mal: ref. The two embedded refs should land in assetWrites
        // with rewritten params; the mal: ref should pass through.
        const innerImage: GraphNode = {
            id: "inner-img",
            type: "image",
            x: 0, y: 0, label: "Shape",
            inputs: [], outputs: [],
            params: { assetRef: "assets/shape.png" } as never,
        } as GraphNode
        const innerBrush: GraphNode = {
            id: "inner-brush",
            type: "brush",
            x: 0, y: 0, label: "B",
            inputs: [], outputs: [],
            params: { previewThumbnail: "assets/preview.png" } as never,
        } as GraphNode
        const innerMalImage: GraphNode = {
            id: "inner-mal",
            type: "image",
            x: 0, y: 0, label: "Bundled",
            inputs: [], outputs: [],
            params: { assetRef: "mal:bundled.png" } as never,
        } as GraphNode
        const sg = subgraphNode("sg-src", { portSlots: [], assetSlots: [] })
        ;(sg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = {
            nodes: [innerImage, innerBrush, innerMalImage],
            connections: [],
        }
        const registry = fakeRegistry({ nodes: [sg] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "subgraph",
            ref: { kind: "userLib", libId: "oils", id: "sg-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        const instance = result.nodes[0]
        expect(instance.type).toBe("subgraph")
        // userLib clones detach from the library — no instanceOf.
        expect(instance.instanceOf).toBeUndefined()

        const cloned = (instance as GraphNode & { subgraph?: { nodes?: GraphNode[] } }).subgraph
        expect(cloned).toBeTruthy()
        expect(cloned?.nodes?.length).toBe(3)

        // Every interior id was regenerated.
        expect(cloned?.nodes?.every(n => n.id !== "inner-img" && n.id !== "inner-brush" && n.id !== "inner-mal")).toBe(true)

        // Two embedded refs got rewritten + queued; the cross-doc
        // mal: ref passed through unchanged.
        expect(result.assetWrites.length).toBe(2)
        const sources = new Set(result.assetWrites.map(t => t.sourceAssetId))
        expect(sources.has("shape.png")).toBe(true)
        expect(sources.has("preview.png")).toBe(true)

        // Find by label (id was regenerated).
        const clonedImage = cloned!.nodes!.find(n => n.label === "Shape")!
        const clonedImageRef = (clonedImage.params as { assetRef?: string }).assetRef
        expect(clonedImageRef?.startsWith("assets/")).toBe(true)
        expect(clonedImageRef).not.toBe("assets/shape.png")

        const clonedBrush = cloned!.nodes!.find(n => n.label === "B")!
        const clonedThumb = (clonedBrush.params as { previewThumbnail?: string }).previewThumbnail
        expect(clonedThumb?.startsWith("assets/")).toBe(true)
        expect(clonedThumb).not.toBe("assets/preview.png")

        const clonedMal = cloned!.nodes!.find(n => n.label === "Bundled")!
        expect((clonedMal.params as { assetRef?: string }).assetRef).toBe("mal:bundled.png")
    })

    test("userLib: rewrite recurses into nested subgraphs", () => {
        // A subgraph containing a subgraph containing an image with
        // an embedded ref — the recursive walk should still rewrite
        // the deepest ref.
        const deepest: GraphNode = {
            id: "deepest",
            type: "image",
            x: 0, y: 0, label: "Deep",
            inputs: [], outputs: [],
            params: { assetRef: "assets/deep.png" } as never,
        } as GraphNode
        const nestedSg: GraphNode = {
            id: "nested-sg",
            type: "subgraph",
            x: 0, y: 0, label: "Inner",
            inputs: [], outputs: [],
            params: {} as never,
        } as GraphNode
        ;(nestedSg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = {
            nodes: [deepest], connections: [],
        }
        const sg = subgraphNode("sg-src", {})
        ;(sg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = {
            nodes: [nestedSg], connections: [],
        }
        const registry = fakeRegistry({ nodes: [sg] })
        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "subgraph",
            ref: { kind: "userLib", libId: "lib", id: "sg-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        expect(result.assetWrites.length).toBe(1)
        expect(result.assetWrites[0].sourceAssetId).toBe("deep.png")
    })

    test("userLib: cross-library refs resolve to embedded form via sourceLibId", () => {
        // A userLib subgraph whose interior references blobs in a
        // *different* userLib. Architectural rule: the cloned doc must
        // not carry any `userLib:` ref. The transfer carries a
        // `sourceLibId` so the host reads from the right library.
        const innerImage: GraphNode = {
            id: "inner-img",
            type: "image",
            x: 0, y: 0, label: "FromOtherLib",
            inputs: [], outputs: [],
            params: { assetRef: "userLib:other-set|texture.png" } as never,
        } as GraphNode
        const sg = subgraphNode("sg-src", {})
        ;(sg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = {
            nodes: [innerImage], connections: [],
        }
        const registry = fakeRegistry({ nodes: [sg] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "subgraph",
            ref: { kind: "userLib", libId: "this-lib", id: "sg-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        // Transfer carries the sourceLibId so the host knows to read
        // from `getUserLibrarySingletonByLibId("other-set")`.
        expect(result.assetWrites.length).toBe(1)
        expect(result.assetWrites[0].sourceLibId).toBe("other-set")
        expect(result.assetWrites[0].sourceAssetId).toBe("texture.png")
        expect(result.assetWrites[0].type).toBe("importedImage")

        // Cloned interior ref is rewritten to embedded — no `userLib:`.
        const cloned = (result.nodes[0] as GraphNode & { subgraph?: { nodes?: GraphNode[] } }).subgraph
        const inner = cloned!.nodes![0]
        const ref = (inner.params as { assetRef?: string }).assetRef
        expect(ref?.startsWith("assets/")).toBe(true)
        expect(ref?.includes("userLib:")).toBe(false)
    })

    test("userLib: regenerates connection ids and remaps endpoints", () => {
        // Two interior nodes wired with one connection. After the
        // clone, every interior + connection id is fresh, and the
        // connection's endpoints + port ids match the new node ids.
        const a: GraphNode = {
            id: "node-a",
            type: "image",
            x: 0, y: 0, label: "A",
            inputs: [], outputs: [{ id: "node-a-out-image", name: "Out", type: "image" }],
            params: {} as never,
        } as GraphNode
        const b: GraphNode = {
            id: "node-b",
            type: "image",
            x: 0, y: 0, label: "B",
            inputs: [{ id: "node-b-in-image", name: "In", type: "image" }],
            outputs: [],
            params: {} as never,
        } as GraphNode
        const conn: Connection = {
            id: "conn-1",
            fromNodeId: "node-a",
            fromPortId: "node-a-out-image",
            toNodeId: "node-b",
            toPortId: "node-b-in-image",
        }
        const sg = subgraphNode("sg-src", {})
        ;(sg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = {
            nodes: [a, b], connections: [conn],
        }
        const registry = fakeRegistry({ nodes: [sg] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "subgraph",
            ref: { kind: "userLib", libId: "lib", id: "sg-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        const cloned = (result.nodes[0] as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph
        expect(cloned?.nodes?.length).toBe(2)
        expect(cloned?.connections?.length).toBe(1)

        const newA = cloned!.nodes!.find(n => n.label === "A")!
        const newB = cloned!.nodes!.find(n => n.label === "B")!
        expect(newA.id).not.toBe("node-a")
        expect(newB.id).not.toBe("node-b")

        const newConn = cloned!.connections![0]
        expect(newConn.id).not.toBe("conn-1")
        expect(newConn.fromNodeId).toBe(newA.id)
        expect(newConn.toNodeId).toBe(newB.id)
        expect(newConn.fromPortId).toBe(`${newA.id}-out-image`)
        expect(newConn.toPortId).toBe(`${newB.id}-in-image`)
    })

    test("invariant: no `userLib:` substring appears anywhere in cloned output", () => {
        // The whole point of the cross-library resolution: dropped
        // userLib assets must produce a self-contained payload. Mix a
        // bunch of ref kinds in one fixture and assert the invariant.
        const innerEmbedded: GraphNode = {
            id: "i1", type: "image", x: 0, y: 0, label: "Embedded",
            inputs: [], outputs: [],
            params: { assetRef: "assets/local.png" } as never,
        } as GraphNode
        const innerCrossLib: GraphNode = {
            id: "i2", type: "image", x: 0, y: 0, label: "OtherLib",
            inputs: [], outputs: [],
            params: { assetRef: "userLib:other|tex.png" } as never,
        } as GraphNode
        const innerMal: GraphNode = {
            id: "i3", type: "image", x: 0, y: 0, label: "MAL",
            inputs: [], outputs: [],
            params: { assetRef: "mal:bundled.png" } as never,
        } as GraphNode
        const innerWithLibInstanceOf: GraphNode = {
            id: "i4", type: "subgraph", x: 0, y: 0, label: "WithInstanceOf",
            inputs: [], outputs: [],
            params: {} as never,
        } as GraphNode
        ;(innerWithLibInstanceOf as { instanceOf?: string }).instanceOf = "userLib:lib|src"
        const sg = subgraphNode("sg-src", {})
        ;(sg as GraphNode & { subgraph?: { nodes?: GraphNode[]; connections?: Connection[] } }).subgraph = {
            nodes: [innerEmbedded, innerCrossLib, innerMal, innerWithLibInstanceOf],
            connections: [],
        }
        const registry = fakeRegistry({ nodes: [sg] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "subgraph",
            ref: { kind: "userLib", libId: "this", id: "sg-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        // Walk the entire cloned payload and assert no `userLib:`
        // substring slipped through anywhere.
        const json = JSON.stringify(result.nodes)
        expect(json.includes("userLib:")).toBe(false)
    })

    test("MAL: one Subgraph clone with deep-cloned params, not an instance (#880)", () => {
        const portSlots = [
            { nodeId: "in-port", direction: "input", name: "Input", type: "image" },
            { nodeId: "out-port", direction: "output", name: "Output", type: "image" },
        ]
        const sg = subgraphNode("sg-src", { portSlots, assetSlots: [] })
        const registry = fakeRegistry({ nodes: [sg] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "subgraph",
            ref: { kind: "mal", id: "sg-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 },
            hasDocHandle: true,
            registry,
        })
        if (!result) throw new Error("payload was null")
        expect(result.nodes.length).toBe(1)
        const clone = result.nodes[0]
        expect(clone.type).toBe("subgraph")
        expect(clone.instanceOf).toBeUndefined()

        // portSlots was deep-cloned, not shared. Mutating the source's
        // array shouldn't affect the clone.
        portSlots.push({ nodeId: "extra", direction: "input", name: "Extra", type: "image" } as never)
        const clonePortSlots = (clone.params as { portSlots: unknown[] }).portSlots
        expect(clonePortSlots.length).toBe(2)
    })
})

// embedded (in-document)

describe("buildAddMalAssetPayload — embedded (in-document) branch", () => {
    test("brush: duplicates into the doc (fresh ids, queued asset writes)", () => {
        const brush = brushNode("brush-src", {
            previewThumbnail: "assets/thumb-brush-src.png",
        })
        const shape = imageNode("shape-img", "assets/import-shape.jpg")
        const conn: Connection = {
            id: "conn-shape",
            fromNodeId: "shape-img", fromPortId: "shape-img-out-image",
            toNodeId: "brush-src", toPortId: "brush-src-in-shape",
        }
        const registry = fakeRegistry({ nodes: [brush, shape], connections: [conn] })

        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "brush",
            ref: { kind: "embedded", id: "brush-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        // Independent duplicate: brush + shape clone with fresh ids.
        expect(result.nodes.length).toBe(2)
        expect(result.nodes[0].type).toBe("brush")
        expect(result.nodes[0].id).not.toBe("brush-src")
        // Bytes queued for the in-doc copy so the duplicate is self-contained.
        expect(result.assetWrites.length).toBe(2)
        // No cross-doc ref leaked into the clone (stays embedded `assets/`).
        const json = JSON.stringify(result.nodes)
        expect(json.includes("userLib:")).toBe(false)
        expect(json.includes("mal:")).toBe(false)
    })

    test("image: duplicates (no instanceOf, fresh embedded ref, byte copy queued)", () => {
        const img = imageNode("img-src", "assets/photo.jpg")
        const registry = fakeRegistry({ nodes: [img] })
        const action: AddMalAssetAction = {
            type: "addAsset", assetType: "image",
            ref: { kind: "embedded", id: "img-src" },
        }
        const result = buildAddMalAssetPayload(action, {
            world: { x: 0, y: 0 }, hasDocHandle: true, registry,
        })
        if (!result) throw new Error("payload was null")

        const instance = result.nodes[0]
        expect(instance.type).toBe("image")
        // A duplicate, not an instance pointing back at the same-document node.
        expect(instance.instanceOf).toBeUndefined()
        const ref = (instance.params as { assetRef?: string }).assetRef
        expect(ref?.startsWith("assets/")).toBe(true)
        expect(ref).not.toBe("assets/photo.jpg")
        expect(result.assetWrites.length).toBe(1)
        expect(result.assetWrites[0].sourceAssetId).toBe("photo.jpg")
    })
})

// shape & error paths

describe("buildAddMalAssetPayload — error paths", () => {
    test("returns null when source node isn't in the registry", () => {
        const registry = fakeRegistry({ nodes: [] })
        const result = buildAddMalAssetPayload(
            { type: "addAsset", assetType: "image", ref: { kind: "mal", id: "missing" } },
            { world: { x: 0, y: 0 }, hasDocHandle: true, registry },
        )
        expect(result).toBe(null)
    })

    test("returns null when source node's type doesn't match assetType", () => {
        // assetType says "brush" but the node is an image.
        const img = imageNode("img-src", "assets/photo.jpg")
        const registry = fakeRegistry({ nodes: [img] })
        const result = buildAddMalAssetPayload(
            { type: "addAsset", assetType: "brush", ref: { kind: "mal", id: "img-src" } },
            { world: { x: 0, y: 0 }, hasDocHandle: true, registry },
        )
        expect(result).toBe(null)
    })
})
