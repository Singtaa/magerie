// Brush Auto-Preview Tests
// Verifies the procedural squiggly stroke generation for brush node preview.
// After #147 R6: generateAutoPreview returns a JS-owned GPU texture id
// (caller releases via gpu.releaseTexture). The transient native canvas
// it built lives only for the duration of the call.

import { describe, describeIf, test, expect } from "./framework"
import { isGPUAvailable, createGPUContext } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import type { BrushGPU } from "../src/brush"
import { generateAutoPreview, getBrushThumbnail, setRecordedBrushPath } from "../src/node-graph"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushPreset } from "../src/brush-library"
import type { BrushSettings } from "../src/brush"
import { PERSISTENCE_ONLY_BRUSH_PARAMS, isPersistenceOnlyDiff } from "../src/node-types"

function makeDefaultSettings(): BrushSettings {
    return {
        size: 12,
        color: { r: 0, g: 0, b: 0 },
        opacity: 1,
        spacing: 0.25,
        blendMode: "normal",
    }
}

describeIf(isGPUAvailable(), "brush auto-preview", () => {
    let gpu: GPUContext

    test("generates a JS-owned preview texture", () => {
        gpu = createGPUContext()!
        const settings = makeDefaultSettings()
        const textureId = generateAutoPreview(
            gpu as unknown as BrushGPU,
            512, 400, settings,
        )

        expect(textureId).toBeDefined()
        expect(typeof textureId).toBe("string")
        if (textureId) {
            expect(textureId.length).toBeGreaterThan(0)
            expect(gpu.hasTexture(textureId)).toBe(true)
            gpu.releaseTexture(textureId)
            expect(gpu.hasTexture(textureId)).toBe(false)
        }
    })

    test("preview works with dynamics enabled", () => {
        gpu = createGPUContext()!
        const settings: BrushSettings = {
            ...makeDefaultSettings(),
            dynamics: {
                size: { min: 0.2, max: 1.0, curve: 1.0 },
                opacity: { min: 0.3, max: 1.0, curve: 1.5 },
            },
        }
        const textureId = generateAutoPreview(
            gpu as unknown as BrushGPU,
            512, 400, settings,
        )

        expect(textureId).toBeDefined()
        if (textureId) {
            expect(gpu.hasTexture(textureId)).toBe(true)
            gpu.releaseTexture(textureId)
        }
    })

    test("preview works with large brush size", () => {
        gpu = createGPUContext()!
        const settings: BrushSettings = {
            ...makeDefaultSettings(),
            size: 100,
        }
        const textureId = generateAutoPreview(
            gpu as unknown as BrushGPU,
            512, 400, settings,
        )

        expect(textureId).toBeDefined()
        if (textureId) {
            expect(gpu.hasTexture(textureId)).toBe(true)
            gpu.releaseTexture(textureId)
        }
    })

    test("end taper narrows the preview tail (re-stamp must reset the dab buffer)", () => {
        // Regression: the auto-preview COLLECTS dabs into an array then
        // batch-renders. End taper's endStroke re-stamp re-fires the buffered
        // dabs; without the onBeforeRestamp reset (dabs.length = 0) the
        // full-size tail and the tapered tail both end up in the array and
        // max-alpha lets the full-size tail win — end taper would be invisible
        // in the preview. customPath is normalized 0-1; constant pressure + no
        // pressure dynamics, so the end taper is the only variable.
        gpu = createGPUContext()!
        const W = 256, H = 256
        const path = [
            { x: 0.12, y: 0.5, pressure: 1.0 },
            { x: 0.40, y: 0.5, pressure: 1.0 },
            { x: 0.65, y: 0.5, pressure: 1.0 },
            { x: 0.88, y: 0.5, pressure: 1.0 },
        ]
        const base: BrushSettings = {
            ...makeDefaultSettings(),
            size: 10,
            dynamics: { size: { min: 1, max: 1, curve: 1 }, opacity: { min: 1, max: 1, curve: 1 } },
        }
        const opaqueTexels = (id: string): number => {
            const rb = gpu.readbackTexture(id)
            if (!rb) return -1
            let n = 0
            // White base (a=1) everywhere, so count NON-white pixels (the
            // painted black stroke) rather than alpha.
            for (let i = 0; i < rb.data.length; i += 4) {
                if (rb.data[i] < 128) n++  // red channel dark => painted
            }
            return n
        }

        const flat = generateAutoPreview(gpu as unknown as BrushGPU, W, H,
            { ...base, taperEndLength: 0 }, path, undefined, "taper-seed")
        const tapered = generateAutoPreview(gpu as unknown as BrushGPU, W, H,
            { ...base, taperEndLength: 0.6, taperSize: 1, taperTip: 0 }, path, undefined, "taper-seed")
        expect(flat).toBeDefined()
        expect(tapered).toBeDefined()
        if (flat && tapered) {
            const flatPainted = opaqueTexels(flat)
            const taperedPainted = opaqueTexels(tapered)
            expect(flatPainted).toBeGreaterThan(0)
            // Tapered stroke paints strictly fewer pixels (the tail narrows).
            expect(taperedPainted).toBeLessThan(flatPainted)
            gpu.releaseTexture(flat)
            gpu.releaseTexture(tapered)
        }
    })

    test("releasing the texture frees it; the underlying native canvas is gone", () => {
        gpu = createGPUContext()!
        const settings = makeDefaultSettings()
        const textureId = generateAutoPreview(
            gpu as unknown as BrushGPU,
            128, 128, settings,
        )
        expect(textureId).toBeDefined()
        if (textureId) {
            gpu.releaseTexture(textureId)
            expect(gpu.hasTexture(textureId)).toBe(false)
        }
    })

    // Determinism (seed handling)
    //
    // The auto-preview regen runs at least twice per stroke commit (the
    // immediate regen on `previewStroke` paramChange + the late one
    // triggered by the 600 ms PNG-capture's `previewThumbnail`
    // paramChange when that's not deduplicated). Without a stable seed
    // those regens re-roll scatter / jitter / random-rotation dabs and
    // the user perceives 2–3 distinct renders of the same stroke. The
    // tests below pin: same seed → byte-identical, no seed → still
    // stable (path-hash fallback), different seed → different pixels.

    function makeScatterStroke(): { x: number; y: number; pressure: number }[] {
        // Diagonal path with enough samples for scatter to be visible.
        const pts: { x: number; y: number; pressure: number }[] = []
        for (let i = 0; i <= 20; i++) {
            const t = i / 20
            pts.push({ x: 0.1 + 0.8 * t, y: 0.1 + 0.8 * t, pressure: 0.8 })
        }
        return pts
    }

    function makeScatterSettings(): BrushSettings {
        return {
            ...makeDefaultSettings(),
            // Stochastic features — without these, seed differences
            // can't produce different pixels and the test is hollow.
            spacingJitter: 0.3,
            jitterLateral: 0.4,
            jitterLinear: 0.2,
            spacing: 0.15,
            size: 18,
        }
    }

    function readbackHash(g: GPUContext, texId: string): string {
        const rb = g.readbackTexture(texId)
        if (!rb) return ""
        // FNV-1a over the readback bytes — collision odds at 32 bits are
        // fine for "are these renders byte-identical" assertions.
        let h = 0x811c9dc5
        const d = rb.data
        for (let i = 0; i < d.length; i++) {
            h ^= d[i]; h = Math.imul(h, 0x01000193)
        }
        return `${rb.width}x${rb.height}:${(h >>> 0).toString(16)}`
    }

    test("same strokeId + path + settings → byte-identical regens", () => {
        gpu = createGPUContext()!
        const settings = makeScatterSettings()
        const path = makeScatterStroke()
        const seed = "test-stroke-deadbeef"
        const a = generateAutoPreview(gpu as unknown as BrushGPU, 256, 256, settings, path, undefined, seed)
        const b = generateAutoPreview(gpu as unknown as BrushGPU, 256, 256, settings, path, undefined, seed)
        expect(a).toBeDefined()
        expect(b).toBeDefined()
        if (a && b) {
            const ha = readbackHash(gpu, a)
            const hb = readbackHash(gpu, b)
            expect(ha).toBe(hb)
            gpu.releaseTexture(a); gpu.releaseTexture(b)
        }
    })

    test("no strokeId → path-hash fallback is stable across regens", () => {
        gpu = createGPUContext()!
        const settings = makeScatterSettings()
        const path = makeScatterStroke()
        // Legacy .mage docs (no persisted seed) hit the FNV-1a path-hash
        // fallback in collectDabsForPath. Same path → same fallback id →
        // identical pixels every regen.
        const a = generateAutoPreview(gpu as unknown as BrushGPU, 256, 256, settings, path)
        const b = generateAutoPreview(gpu as unknown as BrushGPU, 256, 256, settings, path)
        expect(a).toBeDefined()
        expect(b).toBeDefined()
        if (a && b) {
            expect(readbackHash(gpu, a)).toBe(readbackHash(gpu, b))
            gpu.releaseTexture(a); gpu.releaseTexture(b)
        }
    })

    test("different strokeId → different pixels (seed is actually used)", () => {
        gpu = createGPUContext()!
        const settings = makeScatterSettings()
        const path = makeScatterStroke()
        const a = generateAutoPreview(gpu as unknown as BrushGPU, 256, 256, settings, path, undefined, "seed-a")
        const b = generateAutoPreview(gpu as unknown as BrushGPU, 256, 256, settings, path, undefined, "seed-b")
        expect(a).toBeDefined()
        expect(b).toBeDefined()
        if (a && b) {
            // Catches regressions where the strokeId arg gets silently
            // ignored and replays all share one default seed.
            expect(readbackHash(gpu, a)).not.toBe(readbackHash(gpu, b))
            gpu.releaseTexture(a); gpu.releaseTexture(b)
        }
    })

    test("thumbnail cache invalidates on ANY definition field change (#293)", () => {
        gpu = createGPUContext()!
        const makePreset = (overrides: Record<string, unknown>): BrushPreset => ({
            id: "test:cachekey-293",
            name: "CacheKey",
            category: "test",
            isBuiltIn: false,
            sortOrder: 0,
            definition: { ...createDefaultBrushDefinition(), ...overrides },
        } as BrushPreset)
        const brushGpu = gpu as unknown as BrushGPU
        const base = getBrushThumbnail(brushGpu, makePreset({}))
        expect(base).toBeDefined()
        // Identical definition hits the cache (same texture back).
        expect(getBrushThumbnail(brushGpu, makePreset({}))).toBe(base)
        // These fields were all silently omitted from the old hand-maintained
        // key list, leaving stale thumbnails after edits. Any definition
        // change must produce a fresh render now.
        for (const overrides of [
            { flow: 0.3 },
            { dilution: 0.7 },
            { jitterLateral: 0.5 },
            { smoothing: 0.9 },
        ]) {
            const changed = getBrushThumbnail(brushGpu, makePreset(overrides))
            expect(changed).toBeDefined()
            expect(changed).not.toBe(base)
        }
    })

    // A new preview stroke on a node brush does NOT change preset.definition
    // (brushNodeToPreset strips previewStroke), so the cache key folds in the
    // recorded-path version that setRecordedBrushPath bumps. Without that, the
    // picker thumbnail stays the old squiggle after the user re-strokes the
    // brush preview. Pins the preview-stroke half of the live-sync fix.
    test("thumbnail invalidates when a node brush's recorded preview stroke changes", () => {
        gpu = createGPUContext()!
        const brushGpu = gpu as unknown as BrushGPU
        const nodeId = "thumb-stroke-sync"
        const preset = {
            id: `node:${nodeId}`,
            name: "StrokeSync",
            category: "Document",
            isBuiltIn: false,
            sortOrder: 0,
            definition: { ...createDefaultBrushDefinition() },
        } as BrushPreset

        setRecordedBrushPath(nodeId, [
            { x: 10, y: 10, pressure: 1 }, { x: 50, y: 60, pressure: 1 }, { x: 90, y: 30, pressure: 1 },
        ], 1, 0.1, 1, "seedA")
        const first = getBrushThumbnail(brushGpu, preset)
        expect(first).toBeDefined()
        // Same recorded path + definition → cache hit.
        expect(getBrushThumbnail(brushGpu, preset)).toBe(first)

        // User re-strokes the brush preview: a different recorded path.
        setRecordedBrushPath(nodeId, [
            { x: 10, y: 80, pressure: 1 }, { x: 40, y: 10, pressure: 1 }, { x: 95, y: 70, pressure: 1 },
        ], 1, 0.1, 1, "seedB")
        const second = getBrushThumbnail(brushGpu, preset)
        expect(second).toBeDefined()
        expect(second).not.toBe(first)
    })
})

// Persistence-only field guard — no GPU needed
//
// `PERSISTENCE_ONLY_BRUSH_PARAMS` (in node-types/brushDefaults.ts) lists BrushNodeParams
// keys that can change without affecting rendered preview pixels. The
// scheduleAutoPreviewRegen guard in BrushNode.tsx uses isPersistenceOnlyDiff
// to skip the second regen that would otherwise fire ~600ms post-commit when
// the PNG-capture debounce lands.

describe("PERSISTENCE_ONLY_BRUSH_PARAMS drift guard", () => {
    test("set contents are pinned — adding a new persistence-only field requires updating this test", () => {
        // Drift guard: adding a new key to PERSISTENCE_ONLY_BRUSH_PARAMS without
        // a matching test entry surfaces here. Adding a render-affecting key
        // does NOT belong in the set — the regen guard would silently skip
        // user-visible param changes. When this test fails: (1) confirm the
        // new field truly doesn't affect rendered pixels; (2) extend the
        // expected list below.
        // Simple-mode fields (js/src/brush-simple) are bookkeeping only: the
        // macro OUTPUT params ride the same commit and are render-affecting,
        // so the batch still regens; a bare uiMode toggle / record sync does
        // not.
        expect(Array.from(PERSISTENCE_ONLY_BRUSH_PARAMS).sort()).toEqual(
            ["previewThumbnail", "simpleCategory", "simpleMacros", "uiMode"]
        )
    })
})

describe("isPersistenceOnlyDiff", () => {
    test("no diff → returns false (caller decides what to do)", () => {
        expect(isPersistenceOnlyDiff({ size: 12 }, { size: 12 })).toBe(false)
    })

    test("only persistence-only key changed → returns true (skip regen)", () => {
        expect(isPersistenceOnlyDiff(
            { size: 12, previewThumbnail: "abc" },
            { size: 12, previewThumbnail: "def" },
        )).toBe(true)
    })

    test("render-affecting key changed → returns false (regen)", () => {
        expect(isPersistenceOnlyDiff(
            { size: 12, previewThumbnail: "abc" },
            { size: 14, previewThumbnail: "abc" },
        )).toBe(false)
    })

    test("mixed diff (render + persistence) → returns false (regen)", () => {
        expect(isPersistenceOnlyDiff(
            { size: 12, previewThumbnail: "abc" },
            { size: 14, previewThumbnail: "def" },
        )).toBe(false)
    })

    test("new key on cur that isn't persistence-only → returns false", () => {
        expect(isPersistenceOnlyDiff(
            { previewThumbnail: "abc" },
            { previewThumbnail: "abc", color: "#ff0" },
        )).toBe(false)
    })
})
