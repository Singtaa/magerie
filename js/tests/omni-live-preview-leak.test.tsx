// Omni live brush preview — GPU texture lifetime (#292).
// The live-preview fallback used to load shape/grain textures with raw
// magerie.gpu.loadImageFromFile on every cache-miss render and never release
// them (~2 leaked textures per previewed brush per Omni session). It now
// passes the file PATHS through BrushSettings so generateAutoPreview resolves
// them via the shared LRU resolvers (brushSettingsToCanvasOpts), which own
// exactly one texture per path. This test pins the lifetime: repeated
// render/clear cycles must not grow the global texture count per cycle. A
// preview drawn while its shape or grain failed to load is drawn again once
// the resolver loads it (#901).

import { describeIf, test, expect } from "./framework"
import { freshGrainPath, failImageLoads, grainLoaded } from "./test-helpers"
import { isGPUAvailable } from "../src/pipeline"
import {
    getOrCreateLiveBrushPreview,
    clearLivePreviewCache,
} from "../src/node-graph/OmniAssetsTab"
import type { LibraryRegistry } from "../src/library"

/** Locate hard.png across run contexts (same lookup as brush-textured-stamp-aa). */
function hardShapePath(): string | null {
    const rel = "assets/brush-shapes/hard.png"
    const candidates = [
        magerie.fs.bundleResourceDir ? magerie.fs.join(magerie.fs.bundleResourceDir, rel) : "",
        rel,
        magerie.fs.join("..", rel),
    ]
    for (const p of candidates) {
        if (p && magerie.fs.exists(p)) return p
    }
    return null
}

function stubRegistry(shapePath: string): LibraryRegistry {
    const node = { id: "leak-brush", type: "brush", params: { spacing: 0.2 }, label: "LeakProbe" }
    return {
        getNode: (id: string) => (id === "leak-brush" ? node : null),
        getBrushShapePath: () => shapePath,
        getBrushGrainPath: () => null,
    } as unknown as LibraryRegistry
}

describeIf(isGPUAvailable(), "omni live brush preview - texture lifetime (#292)", () => {
    test("render/clear cycles do not grow the texture count per cycle", () => {
        const shapePath = hardShapePath()
        if (!shapePath) throw new Error("hard.png not found (bundle Resources, CWD, ..)")
        const registry = stubRegistry(shapePath)

        // Warm-up: first render pays one-time costs (the LRU resolver's
        // cached shape texture, lazily-created pipeline state).
        expect(getOrCreateLiveBrushPreview("leak-brush", registry)).not.toBe(null)
        clearLivePreviewCache()

        const before = magerie.gpu.getTextureCount()
        for (let i = 0; i < 3; i++) {
            const tex = getOrCreateLiveBrushPreview("leak-brush", registry)
            expect(tex).not.toBe(null)
            clearLivePreviewCache()
        }
        const after = magerie.gpu.getTextureCount()
        // Pre-fix this leaked one untracked shape texture per render (+3
        // here). Post-fix the resolver reuses its single cached entry, and
        // the composite is released by clearLivePreviewCache.
        expect(after - before).toBe(0)
    })

    test("a preview drawn while its grain was unread is drawn again once it loads (#901)", async () => {
        const path = freshGrainPath("charcoal_coarse.jpg")
        const loads = failImageLoads(path, 1)
        const node = { id: "grain-retry", type: "brush", params: { spacing: 0.2 }, label: "GrainRetry" }
        const registry = {
            sourcePath: `unit://${path}`,
            getNode: (id: string) => (id === node.id ? node : null),
            getBrushShapePath: () => null,
            getBrushGrainPath: () => path,
        } as unknown as LibraryRegistry
        const unread = getOrCreateLiveBrushPreview(node.id, registry)
        expect(loads.failed()).toBe(1)
        expect(unread).not.toBe(null)
        await grainLoaded(path)
        expect(getOrCreateLiveBrushPreview(node.id, registry)).not.toBe(unread)
        clearLivePreviewCache()
    })
})
