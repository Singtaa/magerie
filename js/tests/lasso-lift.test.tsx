// Phase 5c: Lift primitive (floatingBuffer.liftFromNodes).
//
// End-to-end GPU test: build a synthetic source texture + per-node mask,
// run liftFromNodes, read back the resulting lifted texture, verify it
// equals (source × mask) per-pixel. Tests Z-order isn't re-applied at
// lift time (it's already baked into the per-node mask) and that
// missing-source-layer nodes are silently skipped.

import {
    liftFromNodes,
    cutFromSources,
    restoreSources,
    releaseLiftedSources,
    commitFloatingBuffer,
    releaseCommitChanges,
    makeNodeTransform,
    type NodePerSelectionMask,
    type NodeTransform,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type LiftedSource,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { describeIf, test, expect } from "./framework"

const gpu = magerie.gpu
function makeImageNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: "image",
        x: props.x,
        y: props.y,
        label: "Image",
        inputs: [],
        outputs: [],
        width: props.width ?? 200,
        height: props.height ?? 200,
        rotation: props.rotation,
        params: props.params,
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

/** Build a synthetic 4×4 RGBA source texture: each pixel is "white at
 *  full alpha" — easy to verify mask zeros propagate correctly. */
function makeWhiteSourceTexture(w: number, h: number): string {
    return gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
}

/** Build a per-node selection mask with the given bytes. */
function makePerNodeMask(nodeId: string, w: number, h: number, mask: Uint8Array): NodePerSelectionMask {
    return { nodeId, canvasW: w, canvasH: h, mask }
}

/** Make a NodeTransform with sensible defaults — 4×4 axis-aligned
 *  centered at (0, 0) with no letterbox. */
function makeIdentityTransform(node: GraphNode): NodeTransform {
    return makeNodeTransform(node, { w: node.width!, h: node.height! })
}

describeIf(gpu !== undefined, "Phase 5c lift - liftFromNodes", () => {
    test("extracts source × mask into a new texture (per-pixel correctness)", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)

        // Mask: top-left 2×2 selected, bottom-right 2×2 selected,
        // top-right + bottom-left zeroed.
        const mask = new Uint8Array([
            255, 255,   0,   0,
            255, 255,   0,   0,
              0,   0, 255, 255,
              0,   0, 255, 255,
        ])

        const node = makeImageNode({ id: "src", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[ node.id, makeIdentityTransform(node) ]])
        const getLayer: GetActiveLayerTexture = (id) =>
            id === "src" ? { textureId: src, layerId: null } : null

        const lifted = liftFromNodes(
            [makePerNodeMask("src", w, h, mask)],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(1)
        expect(lifted[0].sourceNodeId).toBe("src")
        expect(lifted[0].canvasW).toBe(w)
        expect(lifted[0].canvasH).toBe(h)

        const back = gpu!.readbackTexture(lifted[0].liftedTextureId)!
        // Every pixel: lifted alpha should equal mask alpha (source was
        // fully opaque white, so masked output = mask value premultiplied).
        for (let i = 0; i < mask.length; i++) {
            expect(back.data[i * 4 + 3]).toBe(mask[i])
        }

        // Cleanup.
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(src)
    })

    test("multiple source nodes → one lifted piece each", () => {
        const w = 4, h = 4
        const srcA = makeWhiteSourceTexture(w, h)
        const srcB = makeWhiteSourceTexture(w, h)
        const fullMask = new Uint8Array(w * h).fill(255)

        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: w, height: h })
        const nodeB = makeImageNode({ id: "b", x: 100, y: 0, width: w, height: h })
        const transforms = new Map([
            [nodeA.id, makeIdentityTransform(nodeA)],
            [nodeB.id, makeIdentityTransform(nodeB)],
        ])
        const getLayer: GetActiveLayerTexture = (id) => {
            if (id === "a") return { textureId: srcA, layerId: null }
            if (id === "b") return { textureId: srcB, layerId: null }
            return null
        }

        const lifted = liftFromNodes(
            [
                makePerNodeMask("a", w, h, fullMask),
                makePerNodeMask("b", w, h, fullMask),
            ],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(2)
        expect(lifted.map(l => l.sourceNodeId).sort()).toEqual(["a", "b"])

        releaseLiftedSources(lifted)
        gpu!.releaseTexture(srcA)
        gpu!.releaseTexture(srcB)
    })

    test("skips nodes with no source layer texture", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const fullMask = new Uint8Array(w * h).fill(255)

        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])
        // Returns null for "n" → should be skipped.
        const getLayer: GetActiveLayerTexture = () => null

        const lifted = liftFromNodes(
            [makePerNodeMask("n", w, h, fullMask)],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(0)
        gpu!.releaseTexture(src)
    })

    test("skips nodes with missing transform", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const fullMask = new Uint8Array(w * h).fill(255)
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })

        const lifted = liftFromNodes(
            [makePerNodeMask("missing", w, h, fullMask)],
            new Map(),  // no transforms
            getLayer,
        )
        expect(lifted).toHaveLength(0)
        gpu!.releaseTexture(src)
    })

    test("cutFromSources swaps the layer's texture to a mask-erased version", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        // Half-mask: top two rows selected, bottom two rows unselected.
        const mask = new Uint8Array([
            255, 255, 255, 255,
            255, 255, 255, 255,
              0,   0,   0,   0,
              0,   0,   0,   0,
        ])
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })

        // Track what setActiveLayerTexture is called with. RETAIN each id:
        // production callers release their allocations right after the
        // setter (it clones, it doesn't take ownership), so the recorder
        // must hold its own ref to read the pixels back afterwards.
        const swaps: Array<{ nodeId: string; newTextureId: string }> = []
        const setLayer: SetActiveLayerTexture = (nodeId, newTextureId) => {
            gpu!.retainTexture(newTextureId)
            swaps.push({ nodeId, newTextureId })
        }

        const lifted = liftFromNodes([makePerNodeMask("n", w, h, mask)], transforms, getLayer)
        cutFromSources(lifted, setLayer)

        expect(swaps).toHaveLength(1)
        expect(swaps[0].nodeId).toBe("n")
        expect(swaps[0].newTextureId).not.toBe("")

        // Read back the cut texture: top two rows should be transparent
        // (mask erased them), bottom two rows should still be white.
        const back = gpu!.readbackTexture(swaps[0].newTextureId)!
        // Top row, first pixel — transparent
        expect(back.data[0 * 4 + 3]).toBe(0)
        // Bottom row, first pixel — still white
        expect(back.data[12 * 4 + 0]).toBe(255)
        expect(back.data[12 * 4 + 3]).toBe(255)

        gpu!.releaseTexture(swaps[0].newTextureId)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(src)
    })

    test("restoreSources swaps back to the original snapshot (independent copy)", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const mask = new Uint8Array(w * h).fill(255)
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })

        const swaps: Array<string> = []
        const setLayer: SetActiveLayerTexture = (_nodeId, newTextureId) => {
            // Retaining recorder — see the cutFromSources test above.
            gpu!.retainTexture(newTextureId)
            swaps.push(newTextureId)
        }

        const lifted = liftFromNodes([makePerNodeMask("n", w, h, mask)], transforms, getLayer)
        const origSnapshot = lifted[0].originalLayerTextureId
        // The snapshot is an INDEPENDENT copy, NOT the live src id (the cut
        // overwrites the live layer in place, so retaining the id would lose
        // the original — #244).
        expect(origSnapshot).not.toBe(src)
        cutFromSources(lifted, setLayer)
        restoreSources(lifted, setLayer)

        // Two swaps: cut then restore. Restore swaps in the original snapshot.
        expect(swaps).toHaveLength(2)
        expect(swaps[1]).toBe(origSnapshot)
        expect(swaps[1]).not.toBe(swaps[0])

        gpu!.releaseTexture(swaps[0])      // balance the recorder's retain (cut)
        gpu!.releaseTexture(swaps[1])      // balance the recorder's retain (restore)
        releaseLiftedSources(lifted)       // releases snapshot + mask + lifted
        gpu!.releaseTexture(src)           // the test's own src
    })

    test("captures sourceTransform + an independent original snapshot for cancel/undo", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const node = makeImageNode({ id: "n", x: 50, y: 75, width: w, height: h, rotation: 0.3 })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: "layer-1" })

        const lifted = liftFromNodes(
            [makePerNodeMask("n", w, h, new Uint8Array(w * h).fill(255))],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(1)
        expect(lifted[0].sourceLayerId).toBe("layer-1")
        // Independent copy, not the live src id (#244).
        expect(lifted[0].originalLayerTextureId).not.toBe(src)
        expect(lifted[0].originalLayerTextureId).toBeTruthy()
        expect(lifted[0].sourceTransform.nodeX).toBe(50)
        expect(lifted[0].sourceTransform.nodeY).toBe(75)

        releaseLiftedSources(lifted)
        gpu!.releaseTexture(src)
    })
})

// Phase 5e: commit primitive tests. Lift a piece, drag it, commit it onto a
// destination node, verify the destination texture got the piece blitted at
// the right offset and a CommitChange came back wired up for undo.
describeIf(gpu !== undefined, "Phase 5e commit - commitFloatingBuffer", () => {
    test("dragged piece commits onto the same node at the dragged offset", () => {
        // 4×4 source, full mask. After lift the piece holds the original 4×4
        // white. Drag (+canvasX, 0). Commit back onto the same node. Expect
        // the dst texture to be (white in the drag-shifted region, transparent
        // elsewhere — because copyTexture starts from the dest's CURRENT layer
        // which we set up as transparent).
        const w = 8, h = 8
        // Source layer = transparent (so we can see the blit cleanly).
        const layerTex = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        // The piece itself is white (we lift a white-stamp from a separate
        // pre-made white tex via the lift step's mask path).
        const stampTex = makeWhiteSourceTexture(w, h)

        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])

        // First, lift from a "white source" so the piece texture contains
        // white pixels — but we want the dest layer to be the transparent
        // one. Trick: temporarily swap getLayer to return the white tex for
        // the lift, then swap it back to the transparent one for commit.
        let layerForLift = stampTex
        const getLayer: GetActiveLayerTexture = () => ({
            textureId: layerForLift,
            layerId: null,
        })

        const fullMask = new Uint8Array(w * h).fill(255)
        const lifted = liftFromNodes(
            [makePerNodeMask("n", w, h, fullMask)],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(1)

        // Now wire commit-time getLayer to return the transparent dest, and
        // capture what setLayer is called with.
        layerForLift = layerTex
        let installedTextureId = ""
        const setLayer: SetActiveLayerTexture = (_id, newId) => {
            installedTextureId = newId
        }

        // Drag 2 canvas-pixels right, 1 down. With identity contain transform
        // (scale = 1), that's a world delta of (+2, +1).
        const changes = commitFloatingBuffer(
            lifted,
            { x: 2, y: 1 },
            [node],
            () => ({ w, h }),
            getLayer,
            setLayer,
        )
        expect(changes).toHaveLength(1)
        expect(changes[0].destNodeId).toBe("n")
        expect(changes[0].previousTextureId).toBe(layerTex)
        expect(installedTextureId).toBe(changes[0].newTextureId)

        // Read back: piece is 8×8 dragged by (+2, +1) → footprint (2..10, 1..9)
        // clipped to dst 8×8 = dst pixels (2..8, 1..8). Outside that strip:
        // y=0 row (top), x∈[0, 2) col (left), and the piece's own original
        // location (0, 0) which is now empty.
        const back = gpu!.readbackTexture(installedTextureId)!
        // (2, 1) — first pixel of dragged footprint — white
        expect(back.data[(1 * w + 2) * 4 + 0]).toBe(255)
        expect(back.data[(1 * w + 2) * 4 + 3]).toBe(255)
        // (0, 0) — outside dragged footprint → transparent
        expect(back.data[0 * 4 + 3]).toBe(0)
        // (7, 7) — inside dragged footprint → white
        expect(back.data[(7 * w + 7) * 4 + 3]).toBe(255)
        // (1, 7) — left of footprint (x < 2) → transparent
        expect(back.data[(7 * w + 1) * 4 + 3]).toBe(0)
        // (5, 0) — above footprint (y < 1) → transparent
        expect(back.data[(0 * w + 5) * 4 + 3]).toBe(0)

        releaseCommitChanges(changes)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(layerTex)
        gpu!.releaseTexture(stampTex)
    })

    test("piece dragged completely off the only Image node → no commit changes", () => {
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })

        const lifted = liftFromNodes(
            [makePerNodeMask("n", w, h, new Uint8Array(w * h).fill(255))],
            transforms,
            getLayer,
        )
        const setLayer: SetActiveLayerTexture = () => {
            throw new Error("setLayer should not be called when piece is off-canvas")
        }
        const changes = commitFloatingBuffer(
            lifted,
            { x: 1000, y: 1000 },  // way off the only node
            [node],
            () => ({ w, h }),
            getLayer,
            setLayer,
        )
        expect(changes).toHaveLength(0)

        releaseLiftedSources(lifted)
        gpu!.releaseTexture(src)
    })

    test("move fully off the board erases the source and pastes nothing (#244)", () => {
        // Headline #244 behavior: V-move pixels off an Image node onto empty
        // board. The cut erases them from the source; commit finds no
        // destination node to paste into, so the pixels are gone (erased),
        // not duplicated or left behind.
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])

        let currentLayer = src
        const getLayer: GetActiveLayerTexture = () => ({ textureId: currentLayer, layerId: null })
        const swaps: string[] = []
        // Retaining recorder (see the cutFromSources test): production
        // callers release their allocations after the setter, so the mock
        // must own a ref to keep the swap-in-place model readable.
        const setLayer: SetActiveLayerTexture = (_id, newId) => {
            gpu!.retainTexture(newId)
            swaps.push(newId)
            currentLayer = newId
        }

        // Lift the full canvas, then cut (move mode vacates the source region).
        const lifted = liftFromNodes(
            [makePerNodeMask("n", w, h, new Uint8Array(w * h).fill(255))],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(1)
        cutFromSources(lifted, setLayer)

        // Source layer now has the lifted region erased — full mask → the
        // whole 4×4 is transparent.
        expect(swaps).toHaveLength(1)
        const cut = gpu!.readbackTexture(currentLayer)!
        for (let i = 0; i < w * h; i++) {
            expect(cut.data[i * 4 + 3]).toBe(0)
        }

        // Commit with the piece dragged far off the only node → no
        // destination overlaps, so nothing is pasted. Net effect: the pixels
        // were lifted off and never re-pasted = erased. The cut was
        // HISTORY-FREE, so the commit install SYNTHESIZES one change for the
        // vacated source (final state = the post-cut pixels) — that entry is
        // what makes the erase undoable now that the cut itself pushes no
        // canvas history (finding-1 contract).
        const changes = commitFloatingBuffer(
            lifted,
            { x: 1000, y: 1000 },
            [node],
            () => ({ w, h }),
            getLayer,
            setLayer,
        )
        expect(changes).toHaveLength(1)
        expect(changes[0].destNodeId).toBe("n")
        // Install phase: history-free pre-cut restore + counted final
        // install → 3 setter calls total with the cut.
        expect(swaps).toHaveLength(3)

        // The layer ends up erased regardless of the restore dance.
        const final = gpu!.readbackTexture(currentLayer)!
        for (let i = 0; i < w * h; i++) {
            expect(final.data[i * 4 + 3]).toBe(0)
        }

        // Cleanup: one release per recorder retain; releaseCommitChanges
        // frees the change's own refs (previous + installed copy).
        releaseCommitChanges(changes)
        for (const id of swaps) gpu!.releaseTexture(id)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(src)
    })

    test("cancel restores the original pixels when the layer is mutated in place (#244)", () => {
        // Regression: getActiveLayerTexture returns the native session's LIVE
        // layer texture, and setActiveLayerTexture (clonePixels) overwrites it
        // IN PLACE. If lift only RETAINS that id (instead of copying), the cut
        // overwrites the "original" snapshot too, so cancel restores the cut =
        // permanent erase. This harness mimics clonePixels by blitting each
        // swap INTO a fixed layer texture, then verifies cancel brings the
        // original pixels back.
        const w = 4, h = 4
        const layerTex = makeWhiteSourceTexture(w, h)  // fixed "live layer"
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])
        // Always returns the SAME live id — like session.layerTextureId.
        const getLayer: GetActiveLayerTexture = () => ({ textureId: layerTex, layerId: null })
        // Mutates the live layer IN PLACE with REPLACE semantics (mimics
        // clonePixels into nativeLayer — a copy, not an alpha composite).
        // Clear to transparent first so an over-blit replaces rather than
        // composites (otherwise a transparent cut source would keep the
        // dest, masking the very erase we're testing).
        const setLayer: SetActiveLayerTexture = (_nodeId, newId) => {
            gpu!.clearTexture(layerTex, 0, 0, 0, 0)
            gpu!.blitTexture(layerTex, newId, 0, 0, 0, 0, w, h, 0, 1.0)
        }

        // Mask covers the LEFT half (cols 0-1). Cut erases it; cancel must
        // bring it back.
        const mask = new Uint8Array(w * h)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) mask[y * w + x] = x < 2 ? 255 : 0
        }
        const lifted = liftFromNodes([makePerNodeMask("n", w, h, mask)], transforms, getLayer)
        expect(lifted).toHaveLength(1)
        cutFromSources(lifted, setLayer)

        // After the cut the left half is erased on the live layer.
        const cut = gpu!.readbackTexture(layerTex)!
        expect(cut.data[(0 * w + 0) * 4 + 3]).toBe(0)    // left → erased
        expect(cut.data[(0 * w + 3) * 4 + 3]).toBe(255)  // right → intact

        // Cancel: restore must clone the ORIGINAL (white) back, not the cut.
        restoreSources(lifted, setLayer)
        const restored = gpu!.readbackTexture(layerTex)!
        for (let i = 0; i < w * h; i++) {
            expect(restored.data[i * 4 + 3]).toBe(255)  // every pixel white again
            expect(restored.data[i * 4 + 0]).toBe(255)
        }

        releaseLiftedSources(lifted)
        gpu!.releaseTexture(layerTex)
    })

    test("two source pieces dragged onto one dest → one CommitChange (deduped)", () => {
        // Two 4×4 source nodes side by side, lift both, drag both into a
        // big 16×16 dest node. Expect ONE CommitChange (dedup'd by destNodeId)
        // and the dest texture should hold both pieces.
        const w = 4, h = 4
        const dstW = 16, dstH = 16

        const stampTex = makeWhiteSourceTexture(w, h)
        const dstLayerTex = gpu!.createBlankTexture(dstW, dstH, 0, 0, 0, 0)

        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: w, height: h })
        const nodeB = makeImageNode({ id: "b", x: 100, y: 0, width: w, height: h })
        const dstNode = makeImageNode({ id: "dst", x: 200, y: 200, width: dstW, height: dstH })

        const transforms = new Map([
            [nodeA.id, makeIdentityTransform(nodeA)],
            [nodeB.id, makeIdentityTransform(nodeB)],
            [dstNode.id, makeNodeTransform(dstNode, { w: dstW, h: dstH })],
        ])

        // Lift uses the white stamp; commit reads the transparent dst layer.
        const liftLayer: GetActiveLayerTexture = () => ({ textureId: stampTex, layerId: null })
        const lifted = liftFromNodes(
            [
                makePerNodeMask("a", w, h, new Uint8Array(w * h).fill(255)),
                makePerNodeMask("b", w, h, new Uint8Array(w * h).fill(255)),
            ],
            transforms,
            liftLayer,
        )
        expect(lifted).toHaveLength(2)

        // For commit, getLayer must return the dst node's layer for "dst", and
        // the source nodes are not destinations (we're not committing back to
        // them — we're dragging onto dst). Source layer lookups don't happen
        // in commit because sources are eligibility-filtered out of `dests`
        // only when they overlap. To prevent self-overlap, drag each piece
        // far enough that its world bbox is fully inside dst node only.
        const commitLayer: GetActiveLayerTexture = (id) =>
            id === "dst" ? { textureId: dstLayerTex, layerId: null } :
            id === "a" || id === "b" ? { textureId: stampTex, layerId: null } :
            null
        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const setLayer: SetActiveLayerTexture = (id, newId) => setCalls.push({ nodeId: id, newId })

        // dst is at (200, 200), w=h=16. Piece A starts at world (0,0)..(4,4)
        // — drag (+202, +202) lands it at (202..206, 202..206) → dst canvas
        // coords (2..6, 2..6). Piece B starts at world (100, 0)..(104, 4) —
        // drag (+102, +208) lands it at (202..206, 208..212) → dst canvas
        // coords (2..6, 8..12). No overlap on dst, both inside dst.
        // We can't pass per-piece deltas in this API, so drag has to be a
        // single delta. Pick deltas that put both pieces inside dst:
        //   piece A: world (0,0) → drag (+202, +202) → land (202..206, 202..206)
        //   piece B: world (100,0) → drag (+202, +202) → land (302..306, 202..206)
        // dst occupies x∈[200, 216], y∈[200, 216] — piece B's x is 302..306
        // which is OUTSIDE dst. So we'd only commit piece A.
        // Reframe: only test single-piece commit dedup with one piece, OR
        // place both source nodes adjacent so both land inside dst with one
        // shared delta. Move nodeB to x=10 so both pieces fit inside dst.
        const nodeB2 = makeImageNode({ id: "b", x: 10, y: 0, width: w, height: h })
        const transforms2 = new Map([
            [nodeA.id, makeIdentityTransform(nodeA)],
            [nodeB2.id, makeIdentityTransform(nodeB2)],
            [dstNode.id, makeNodeTransform(dstNode, { w: dstW, h: dstH })],
        ])
        // Re-lift with the corrected node positions.
        releaseLiftedSources(lifted)
        const lifted2 = liftFromNodes(
            [
                makePerNodeMask("a", w, h, new Uint8Array(w * h).fill(255)),
                makePerNodeMask("b", w, h, new Uint8Array(w * h).fill(255)),
            ],
            transforms2,
            liftLayer,
        )
        expect(lifted2).toHaveLength(2)

        // dst at (200, 200), 16×16 → world x∈[200, 216], y∈[200, 216].
        // Drag (+201, +201): piece A → (201, 201), piece B → (211, 201). Both
        // land inside dst. Piece A → dst canvas (1..5, 1..5); piece B → dst
        // canvas (11..15, 1..5). No mutual overlap.
        const changes = commitFloatingBuffer(
            lifted2,
            { x: 201, y: 201 },
            [nodeA, nodeB2, dstNode],
            (n) => (n.id === "dst" ? { w: dstW, h: dstH } : { w, h }),
            commitLayer,
            setLayer,
        )

        // ONE CommitChange (dedup'd by destNodeId), but multiple set calls
        // are filtered into one final install.
        expect(changes).toHaveLength(1)
        expect(changes[0].destNodeId).toBe("dst")
        expect(setCalls).toHaveLength(1)
        expect(setCalls[0].nodeId).toBe("dst")

        // Verify both pieces landed: dst (1, 1) should be white (piece A),
        // dst (11, 1) should be white (piece B), dst (8, 8) should be
        // transparent (no piece).
        const back = gpu!.readbackTexture(setCalls[0].newId)!
        expect(back.data[(1 * dstW + 1) * 4 + 3]).toBe(255)   // piece A
        expect(back.data[(1 * dstW + 11) * 4 + 3]).toBe(255)  // piece B
        expect(back.data[(8 * dstW + 8) * 4 + 3]).toBe(0)     // gap

        releaseCommitChanges(changes)
        releaseLiftedSources(lifted2)
        gpu!.releaseTexture(stampTex)
        gpu!.releaseTexture(dstLayerTex)
    })

    test("releaseCommitChanges releases retained previousTextureId", () => {
        // Build a minimal commit, then call releaseCommitChanges and verify
        // the previous texture refcount drops by one (we'd see it actually
        // freed when our outer release is called).
        const w = 4, h = 4
        const src = makeWhiteSourceTexture(w, h)
        const dstLayer = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])

        let layerForLift = src
        const getLayer: GetActiveLayerTexture = () => ({ textureId: layerForLift, layerId: null })
        const lifted = liftFromNodes(
            [makePerNodeMask("n", w, h, new Uint8Array(w * h).fill(255))],
            transforms,
            getLayer,
        )
        layerForLift = dstLayer
        const setLayer: SetActiveLayerTexture = () => { /* no-op for this test */ }

        const changes = commitFloatingBuffer(
            lifted,
            { x: 0, y: 0 },
            [node],
            () => ({ w, h }),
            getLayer,
            setLayer,
        )
        expect(changes).toHaveLength(1)
        expect(changes[0].previousTextureId).toBe(dstLayer)

        // releaseCommitChanges should release the retained previous texture
        // exactly once. Call it then release our own dstLayer reference;
        // there should be no double-free / no leak (best we can verify
        // without instrumentation is "doesn't throw").
        releaseCommitChanges(changes)
        // Also release the new texture commit installed (we never set it
        // anywhere).
        gpu!.releaseTexture(changes[0].newTextureId)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(src)
        gpu!.releaseTexture(dstLayer)
    })

    test("clone mode: lift+commit without cut leaves source bytes byte-identical", () => {
        // User-visible invariant for Alt+V-drag (clone mode): the source
        // texture's pixels MUST be unchanged after the drag commits, while
        // the destination texture (the new one returned via setLayer) holds
        // the lifted piece at the dragged offset.
        //
        // At the primitive level this just means: skip cutFromSources and
        // run lift + commit. commit's copyTexture creates a NEW dest texture
        // (rather than mutating the source layer), so the source ID's bytes
        // remain whatever they were at lift time.
        //
        // This guards against a future change that lets commitFloatingBuffer
        // write into the source texture itself (or a refactor that conflates
        // "source ID" and "dest ID" when they're the same node).
        const w = 8, h = 8
        // Build a source texture with a recognisable pattern: a white
        // 2-pixel-wide vertical stripe at columns 0..1, transparent elsewhere.
        // We'll lift the full-canvas mask, drag right, and verify the source
        // still has the stripe at columns 0..1 (clone preserves it).
        const sourceLayer = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        // Stamp the white stripe via a filled blit from a white tex.
        const whiteTex = gpu!.createBlankTexture(2, h, 1, 1, 1, 1)
        gpu!.blitTexture(sourceLayer, whiteTex, 0, 0, 0, 0, 2, h, 0, 1.0)
        gpu!.releaseTexture(whiteTex)

        // Snapshot the source bytes before any lasso operation.
        const before = gpu!.readbackTexture(sourceLayer)!
        // Sanity: column 0 is white opaque, column 4 is transparent.
        expect(before.data[(0 * w + 0) * 4 + 0]).toBe(255)
        expect(before.data[(0 * w + 0) * 4 + 3]).toBe(255)
        expect(before.data[(0 * w + 4) * 4 + 3]).toBe(0)

        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const transforms = new Map([[node.id, makeIdentityTransform(node)]])

        // Full mask — lift the entire canvas. Drag right by 4 px so the
        // stripe lands at columns 4..5 in the dest, which is the part of the
        // source that's currently transparent.
        const fullMask = new Uint8Array(w * h).fill(255)
        const getLayer: GetActiveLayerTexture = () => ({ textureId: sourceLayer, layerId: null })
        const lifted = liftFromNodes(
            [{ nodeId: "n", canvasW: w, canvasH: h, mask: fullMask }],
            transforms,
            getLayer,
        )
        expect(lifted).toHaveLength(1)

        // CLONE MODE: skip cutFromSources. Source layer stays whole.
        // (Move mode would cutFromSources(lifted, setLayer) here.)

        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const setLayer: SetActiveLayerTexture = (id, newId) => setCalls.push({ nodeId: id, newId })

        const changes = commitFloatingBuffer(
            lifted,
            { x: 4, y: 0 },  // drag right by 4 pixels
            [node],
            () => ({ w, h }),
            getLayer,
            setLayer,
        )

        // Source preservation
        // Re-read sourceLayer's bytes — MUST equal `before` byte-for-byte.
        // The stripe at columns 0..1 is intact; columns 2..7 still transparent.
        const after = gpu!.readbackTexture(sourceLayer)!
        expect(after.data.length).toBe(before.data.length)
        for (let i = 0; i < before.data.length; i++) {
            expect(after.data[i]).toBe(before.data[i])
        }

        // Dest correctness
        // commit produced a new texture (a copy of source, plus the blitted
        // piece at the dragged offset). The cloned stripe should now be
        // visible at columns 4..5 AND the original stripe at columns 0..1
        // is also preserved (because copyTexture started from the source
        // layer, which still has the stripe).
        expect(changes).toHaveLength(1)
        const dest = gpu!.readbackTexture(changes[0].newTextureId)!
        // Original stripe (0..1) — preserved via copyTexture.
        expect(dest.data[(0 * w + 0) * 4 + 3]).toBe(255)
        expect(dest.data[(0 * w + 1) * 4 + 3]).toBe(255)
        // Cloned stripe (4..5) — blitted from the lifted piece.
        expect(dest.data[(0 * w + 4) * 4 + 3]).toBe(255)
        expect(dest.data[(0 * w + 5) * 4 + 3]).toBe(255)
        // Gap (2..3) — transparent in both source and lifted, so still empty.
        expect(dest.data[(0 * w + 2) * 4 + 3]).toBe(0)
        expect(dest.data[(0 * w + 3) * 4 + 3]).toBe(0)

        // Cleanup.
        releaseCommitChanges(changes)
        gpu!.releaseTexture(changes[0].newTextureId)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(sourceLayer)
    })
})
