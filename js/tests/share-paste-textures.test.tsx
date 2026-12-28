// A pasted textured brush must arrive WITH its textures (#566).
//
// Field report (a brush with shape and grain wired): "when I do the Copy
// to Clipboard and paste back to the Magerie app, the 2 textures shown are
// both pure white."
//
// Every step was individually reasonable; the combination was the bug:
//
//   1. usePackageImport blanks `{ $asset: hash }` markers to "" before the
//      node reaches the graph, so the Image executor does not choke on an
//      object where it expects a string.
//   2. The node executes with assetRef "". The executor finds nothing to
//      bootstrap its bottom layer from, creates a WHITE texture -
//      createBlankTexture(w, h, 1, 1, 1, 1) - and CACHES it under
//      `paintCanvasTextureId:<layerId>`.
//   3. The fetch lands and assetRef is patched. The pipeline re-executes, but
//      the executor's `isCached` guard is now true, so it never reads assetRef
//      again. The white is permanent.
//
// The fix is pinned at the seam: after patching the ref, the import drops the
// bootstrap cache it caused to be created.

import { describe, test, expect } from "./framework"
import { bootstrapCacheKeys } from "../src/node-graph"

const layered = (layerId: string) => ({
    type: "image",
    params: { assetRef: "", layers: [{ id: layerId, name: "Layer 1" }] },
})

describe("bootstrapCacheKeys", () => {
    test("names the bottom layer's cached bootstrap so it can be dropped", () => {
        expect(bootstrapCacheKeys(layered("layer-a"), "assetRef")).toEqual([
            "paintCanvasTextureId:layer-a",
            "canvasDataAssetId:layer-a",
        ])
    })

    test("returns BOTH keys, because either one alone keeps the guard true", () => {
        // The executor's guard is
        //   (tex && hasTexture(tex)) || !!assetId
        // so a fix that dropped only the texture id would look right and still
        // render white. This is the assertion that catches that mistake.
        const keys = bootstrapCacheKeys(layered("layer-a"), "assetRef")
        expect(keys.length).toBe(2)
        expect(keys.some(k => k.startsWith("paintCanvasTextureId:"))).toBe(true)
        expect(keys.some(k => k.startsWith("canvasDataAssetId:"))).toBe(true)
    })

    test("uses the BOTTOM layer, not the active or the last one", () => {
        // The executor bootstraps layers[0]; clearing any other layer's cache
        // would leave the white one in place.
        const node = {
            type: "image",
            params: { layers: [{ id: "bottom" }, { id: "middle" }, { id: "top" }] },
        }
        expect(bootstrapCacheKeys(node, "assetRef")).toEqual([
            "paintCanvasTextureId:bottom",
            "canvasDataAssetId:bottom",
        ])
    })

    test("does nothing for params that have no bootstrap cache", () => {
        // Clearing pipeline state for an unrelated patch would throw away a
        // node's painted canvas.
        expect(bootstrapCacheKeys(layered("layer-a"), "canvasWidth")).toEqual([])
        expect(bootstrapCacheKeys({ type: "brush", params: {} }, "assetRef")).toEqual([])
        expect(bootstrapCacheKeys({ type: "image", params: {} }, "assetRef")).toEqual([])
        expect(bootstrapCacheKeys({ type: "image", params: { layers: [] } }, "assetRef")).toEqual([])
        expect(bootstrapCacheKeys(undefined, "assetRef")).toEqual([])
    })
})
