// Library panel entry lag (#557): live brush previews must be cached
// across tab entries and generated off the synchronous mount path, and MAL
// must ship baked thumbnails so its brushes never hit the live path at all.
//
// Pre-fix, entering the Library regenerated every thumb-less brush
// preview synchronously (~1s cold / ~300ms per re-entry with the shipped
// MAL): the cache was cleared on every tab unmount and generation ran in
// the first render pass.

import React from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    expectElement,
    mountTestHarness,
    pressKey,
    flushAll,
    flushTimers,
    elementExists,
} from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import {
    getOrCreateLiveBrushPreview,
    clearLivePreviewCache,
} from "../src/node-graph/OmniAssetsTab"
import { getMalSingleton, getMalSingletonError } from "../src/mal"
import type { LibraryRegistry } from "../src/library"
import type { Graph } from "../src/node-graph/types"

function stubRegistry(sourcePath: string, node: { id: string; type: string; params: object; label: string }): LibraryRegistry {
    return {
        sourcePath,
        getNode: (id: string) => (id === node.id ? node : null),
        getBrushShapePath: () => null,
        getBrushGrainPath: () => null,
    } as unknown as LibraryRegistry
}

describeIf(isGPUAvailable(), "omni live brush preview - persistent cache", () => {
    test("cache hit returns the same texture; params edit invalidates and releases", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const node = { id: "cache-brush", type: "brush", params: { spacing: 0.2 }, label: "CacheProbe" }
        const registry = stubRegistry("unit://preview-cache", node)

        const a = getOrCreateLiveBrushPreview("cache-brush", registry)
        expect(a).not.toBe(null)
        const countAfterA = gpu.getTextureCount()

        // Second resolve: cache hit — same texture id, nothing new allocated.
        const b = getOrCreateLiveBrushPreview("cache-brush", registry)
        expect(b).toBe(a)
        expect(gpu.getTextureCount()).toBe(countAfterA)

        // Edit the brush: entry invalidates (fresh texture) and the stale
        // texture is released (net texture count unchanged).
        node.params = { spacing: 0.35 }
        const c = getOrCreateLiveBrushPreview("cache-brush", registry)
        expect(c).not.toBe(null)
        expect(c).not.toBe(a)
        expect(gpu.getTextureCount()).toBe(countAfterA)

        // Same brush id in a DIFFERENT library must not collide.
        const other = stubRegistry("unit://other-lib", { ...node, params: { spacing: 0.35 } })
        const d = getOrCreateLiveBrushPreview("cache-brush", other)
        expect(d).not.toBe(null)
        expect(d).not.toBe(c)

        clearLivePreviewCache()
    })

    test("previews stream in async and survive closing and reopening the Library without regenerating", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const brushNode = {
            id: "live-brush-1",
            type: "brush",
            x: 100,
            y: 100,
            label: "LivePreviewProbe",
            exported: true,
            inputs: [],
            outputs: [],
            params: { spacing: 0.15 },
        }
        const graph = { nodes: [brushNode], connections: [] } as unknown as Graph
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)

        // Shift+Tab on the board: the Library panel.
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab", magerie.Modifier.Shift)
        expect(elementExists("omni-library-title")).toBe(true)

        const tile = "omni-asset-brush-doc-live-brush-1"
        const thumb = `${tile}-thumb`
        expectElement(tile).toBeVisible()

        // Async delivery: draining the generation queue's timers must
        // produce the rendered thumbnail on the tile.
        flushTimers()
        flushAll()
        expectElement(thumb).toBeVisible()

        // Close the Library (unmounts OmniAssetsTab)...
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("omni-menu")).toBe(false)
        expect(elementExists(tile)).toBe(false)

        // ...and come back: the thumb re-appears from cache with NO new
        // texture allocations (pre-fix this regenerated every preview:
        // texture count grew and the thumb needed another queue drain).
        const texCountBefore = gpu.getTextureCount()
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab", magerie.Modifier.Shift)
        flushAll()
        expectElement(tile).toBeVisible()
        expectElement(thumb).toBeVisible()
        expect(gpu.getTextureCount()).toBe(texCountBefore)

        clearLivePreviewCache()
    })
})

// Data ratchet for the bake-mal-thumbnails populator: MAL brushes must ship
// with baked previewThumbnail blobs. A thumb-less MAL brush silently drops
// every user onto the live-render fallback (the Library-entry lag this
// suite pins), so fail loud with the fix-it command instead.
describe("MAL baked thumbnails (data ratchet)", () => {
    test("every MAL brush ships a previewThumbnail blob", () => {
        const mal = getMalSingleton()
        if (!mal) throw new Error(`the shipped MAL library did not load: ${getMalSingletonError()}`)
        const brushes = mal.list().filter(m => m.type === "brush")
        const failures: string[] = []
        for (const meta of brushes) {
            const node = mal.getNode(meta.id)
            const ref = (node?.params as { previewThumbnail?: string } | undefined)?.previewThumbnail
            if (!ref) {
                failures.push(`${meta.label} (${meta.id}): no previewThumbnail`)
                continue
            }
            const blobId = ref.startsWith("assets/") ? ref.slice("assets/".length) : ref
            const bytes = mal.readBlob(blobId)
            if (!bytes || bytes.byteLength === 0) {
                failures.push(`${meta.label} (${meta.id}): previewThumbnail blob "${blobId}" missing/empty`)
            }
        }
        // Liveness: the shipped MAL is expected to contain brushes; if this
        // ever legitimately drops to zero the ratchet should be revisited.
        expect(brushes.length > 0).toBe(true)
        expect(
            failures.length === 0
                ? ""
                : `run ./make-fixture.sh bake-mal-thumbnails - ${failures.join(" | ")}`
        ).toBe("")
    })

    test("no MAL brush carries leaked Simple-mode state or an asset path (#690)", () => {
        // An in-app open used to fill a saved brush's missing keys with the
        // Pencil chip, and a save shipped them: every brush claimed Pencil,
        // and an unwired port painted Pencil's brick / graphite through its
        // `*AssetPath` fallback. A MAL brush is a plain tuned definition fed
        // by wires (rebuild-mal's cleanParams).
        const mal = getMalSingleton()
        if (!mal) throw new Error(`the shipped MAL library did not load: ${getMalSingletonError()}`)
        const brushes = mal.list().filter(m => m.type === "brush")
        expect(brushes.length > 0).toBe(true)
        const forbidden = ["uiMode", "simpleCategory", "simpleMacros", "shapeAssetPath", "grainAssetPath"]
        const leaks = brushes.flatMap(meta => {
            const p = (mal.getNode(meta.id)?.params ?? {}) as Record<string, unknown>
            const keys = forbidden.filter(k => k in p)
            return keys.length ? [`${meta.label}: ${keys.join(",")}`] : []
        })
        expect(leaks.length === 0 ? "" : `run ./make-fixture.sh strip-mal-simple-state - ${leaks.join(" | ")}`).toBe("")
    })
})
