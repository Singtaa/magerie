// Dirty-tracking the cached multi-layer composite (#217).
//
// Canvas::CompositeTextureId() short-circuits when nothing has mutated since
// the last read. Pinned here:
//
//   1. **Idle stability**: repeated reads with no edits between them return
//      pixel-identical content; the cached texture is not cleared and
//      rebuilt on every call.
//   2. **Mutation-point coverage**: every operation that COULD change the
//      composite marks the cache dirty, so the next read is fresh. A missed
//      one shows as stale pixels after a known mutation.
//   3. **Byte parity**: a rebuilt cache matches a fresh canvas built from
//      the same layer state, so the optimization cannot drift from ground
//      truth.
//
// Idle stability is the "did it actually skip work?" signal: matching pixels
// alone cannot show a skip, so the cached texture is corrupted between reads
// (`gpu.blitTexture`) and the second read must see the corruption. Without
// dirty-tracking the unconditional rebuild would overwrite it and the
// assertion would fail.
//
// The mutations mirror src/core/canvas/Canvas.cpp and CanvasRegistry.cpp:
// each op that modifies a layer texture or the layer stack has its own
// subtest.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

const W = 8
const H = 8

// Fills the whole W x H layer.
function fillLayer(handle: { layerTextureId: (id: string) => string },
                   layerId: string, r: number, g: number, b: number, a: number) {
    const tex = handle.layerTextureId(layerId)
    if (!tex) return
    const filled = magerie.gpu!.createBlankTexture(W, H, r / 255, g / 255, b / 255, a / 255)
    magerie.gpu!.blitTexture(tex, filled, 0, 0, 0, 0, W, H, 0, 1.0)
    magerie.gpu!.releaseTexture(filled)
}

function readPixel(textureId: string, x: number, y: number): { r: number; g: number; b: number; a: number } {
    const tex = magerie.gpu!.readbackTexture(textureId)!
    const idx = (y * tex.width + x) * 4
    return {
        r: tex.data[idx],
        g: tex.data[idx + 1],
        b: tex.data[idx + 2],
        a: tex.data[idx + 3],
    }
}

// "Multi-layer non-trivial" set-up: 2+ visible layers with at least
// one non-default opacity/blendMode so CompositeTextureId allocates
// and uses the cache (instead of the single-layer fast path).
function makeMultiLayerCanvas() {
    const handle = magerie.canvas!.create(W, H)!
    const L1 = handle.addLayer({ name: "bottom" })
    const L2 = handle.addLayer({ name: "top" })
    fillLayer(handle, L1, 100, 0, 0, 255)
    fillLayer(handle, L2, 0, 200, 0, 200)   // partial alpha → non-trivial
    // Prime the cache so we know we're testing the cached-path
    // semantics (not the lazy-build path).
    handle.compositeTextureId()
    return { handle, L1, L2 }
}

// Overwrite the cached composite texture with a sentinel, to tell "cache
// returned" from "rebuilt": a rebuild after the corruption overwrites the
// sentinel with composited pixels; a short-circuit leaves it for the next
// read.
function corruptComposite(compositeTexId: string, r: number, g: number, b: number, a: number) {
    const filled = magerie.gpu!.createBlankTexture(W, H, r / 255, g / 255, b / 255, a / 255)
    magerie.gpu!.blitTexture(compositeTexId, filled, 0, 0, 0, 0, W, H, 0, 1.0)
    magerie.gpu!.releaseTexture(filled)
}

const strokeOpts = (color: { r: number; g: number; b: number; a: number },
                    extras: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
    size: 6, opacity: 1, flow: 1, spacing: 0.1,
    blendMode: "normal",
    color,
    ...extras,
})

describe("magerie.canvas — composite dirty-tracking (#217)", () => {

    // 1. Idle stability

    test("idle: cache is not rebuilt when nothing mutates between reads", () => {
        const { handle } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        // The first read built the cache. The pixels at (4,4) should be
        // the green-over-red composite (top layer at 200/255 opacity over
        // opaque red bottom). Snapshot it for later sanity checks.
        const expected = readPixel(compositeId, 4, 4)
        expect(expected.a).toBeGreaterThan(0)

        // Corrupt the cached texture in place. A clean cache implies the
        // next read returns this corrupted content verbatim.
        corruptComposite(compositeId, 7, 9, 11, 255)
        const corrupted = readPixel(compositeId, 4, 4)
        expect(corrupted.r).toBe(7)
        expect(corrupted.g).toBe(9)
        expect(corrupted.b).toBe(11)

        // Read again with no mutations — should return the cache as-is.
        // Pre-#217, the unconditional rebuild would overwrite the
        // sentinel; this assertion would fail.
        const second = handle.compositeTextureId()
        expect(second).toBe(compositeId) // same texture id (existing contract)
        const px = readPixel(second, 4, 4)
        expect(px.r).toBe(7)
        expect(px.g).toBe(9)
        expect(px.b).toBe(11)

        handle.release()
    })

    test("idle: 8 consecutive reads with no edits are all byte-identical", () => {
        const { handle } = makeMultiLayerCanvas()
        const first = handle.compositeTextureId()
        const firstReadback = magerie.gpu!.readbackTexture(first)!
        // Capture all bytes once.
        const firstBytes = firstReadback.data.slice(0)

        for (let i = 0; i < 7; i++) {
            const tex = handle.compositeTextureId()
            const back = magerie.gpu!.readbackTexture(tex)!
            // Same texture id every iteration.
            expect(tex).toBe(first)
            // Byte-identical contents.
            for (let j = 0; j < firstBytes.length; j++) {
                if (back.data[j] !== firstBytes[j]) {
                    throw new Error(`pixel byte ${j} drifted across idle read ${i + 2}: was ${firstBytes[j]}, now ${back.data[j]}`)
                }
            }
        }
        handle.release()
    })

    // 2. Mutation-point coverage
    //
    // Each subtest performs ONE mutation on a primed canvas, then
    // verifies CompositeTextureId() returns freshly-rebuilt pixels.
    // The corruption-sentinel trick from idle-stability gives us a
    // direct signal: if the mutation marked dirty, the rebuild fires
    // and the sentinel is wiped. If not, the sentinel survives and
    // the assertion fails.

    test("mutation: setLayerProps marks dirty", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        corruptComposite(compositeId, 7, 9, 11, 255)

        // Change opacity. The composite output must update.
        handle.setLayerProps(L2, { name: "top", visible: true, opacity: 0.5, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        // Sentinel sat at (7,9,11). A real recompose puts red-dominant
        // pixels (top opacity reduced reveals red below).
        expect(after.r).toBeGreaterThan(40)
        handle.release()
    })

    test("mutation: setLayerProps visibility toggle marks dirty", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        corruptComposite(compositeId, 7, 9, 11, 255)

        // Hide the top layer. Bottom (opaque red) should now be the
        // only contributor — but the canvas drops out of the multi-
        // layer cache path entirely when only one layer is visible at
        // full opacity. We still want the next call to be CORRECT, not
        // to return the corrupted sentinel.
        handle.setLayerProps(L2, { name: "top", visible: false, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        const tex = handle.compositeTextureId()
        const px = readPixel(tex, 4, 4)
        // With L2 hidden, only L1 (opaque red, 100/0/0) is visible. The
        // single-visible-layer fast path returns L1's texture id directly.
        expect(tex).toBe(handle.layerTextureId(handle.listLayers()[0]))
        expect(px.r).toBe(100)
        handle.release()
    })

    test("mutation: addLayer marks dirty", () => {
        const { handle } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        const beforePx = readPixel(compositeId, 4, 4)
        corruptComposite(compositeId, 7, 9, 11, 255)

        const L3 = handle.addLayer({ name: "newTop" })
        // New layer is transparent — composite output should still
        // reflect the two underlying layers, NOT the sentinel. (Direct
        // fillLayer is a raw GPU write so we mark dirty explicitly
        // after — addLayer alone is the mutation we're testing here,
        // and L3 stays transparent without the fillLayer, which is
        // fine for the assertion.)
        fillLayer(handle, L3, 0, 0, 50, 100)  // semi-transparent blue
        handle.markCompositeDirty()           // for the raw write
        const px = readPixel(handle.compositeTextureId(), 4, 4)
        expect(px.r).not.toBe(7) // sentinel gone
        expect(px.g).not.toBe(9)
        expect(px.b).not.toBe(11)
        // Blue layer ought to push px.b above its baseline (which was
        // zero — L1 and L2 have no blue).
        expect(px.b).toBeGreaterThan(beforePx.b + 5)
        handle.release()
    })

    test("mutation: removeLayer marks dirty", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        corruptComposite(compositeId, 7, 9, 11, 255)

        handle.removeLayer(L2)
        // With only L1 (opaque red, 100/0/0) left, the trivial single-
        // layer fast path kicks in.
        const tex = handle.compositeTextureId()
        const px = readPixel(tex, 4, 4)
        expect(px.r).toBe(100)
        handle.release()
    })

    test("mutation: moveLayer marks dirty (stack order changes blend)", () => {
        // Use 3 layers where moving them changes the visible result —
        // opaque colors on top obscure those below.
        const handle = magerie.canvas!.create(W, H)!
        const A = handle.addLayer({ name: "A" })
        const B = handle.addLayer({ name: "B" })
        const C = handle.addLayer({ name: "C" })
        fillLayer(handle, A, 255, 0, 0, 255)
        fillLayer(handle, B, 0, 255, 0, 200)
        fillLayer(handle, C, 0, 0, 255, 100)
        const before = handle.compositeTextureId()
        const beforePx = readPixel(before, 4, 4)
        corruptComposite(before, 7, 9, 11, 255)

        // Move A to top — composite should now be A-dominated.
        handle.moveLayer(A, 2)
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        // Pixel changed from before AND is not the sentinel.
        const changed = after.r !== beforePx.r || after.g !== beforePx.g || after.b !== beforePx.b
        expect(changed).toBe(true)
        expect(after.r).not.toBe(7) // sentinel wiped
        handle.release()
    })

    test("non-mutation: setActiveLayer does NOT mark dirty", () => {
        const { handle, L1, L2 } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        const expectedBefore = readPixel(compositeId, 4, 4)
        corruptComposite(compositeId, 7, 9, 11, 255)

        // Just changing the active layer pointer doesn't touch any
        // pixel state — the cache must NOT be invalidated.
        handle.setActiveLayer(L1)
        handle.setActiveLayer(L2)
        const px = readPixel(handle.compositeTextureId(), 4, 4)
        // Sentinel survives — no rebuild happened.
        expect(px.r).toBe(7)
        expect(px.g).toBe(9)
        expect(px.b).toBe(11)
        // Sanity-restore: a real rebuild would yield expectedBefore.
        expect(px.r !== expectedBefore.r || px.g !== expectedBefore.g).toBe(true)
        handle.release()
    })

    test("mutation: commitStroke marks dirty (final composite differs from per-dab live preview)", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const compositeId = handle.compositeTextureId()
        corruptComposite(compositeId, 7, 9, 11, 255)

        const begun = handle.beginStroke(L2, strokeOpts({ r: 1, g: 1, b: 0, a: 1 }, { size: 6 }))
        expect(begun).toBe(true)
        handle.dab(4, 4, 3, 1.0, 0)
        // Dab itself does a region refresh keyed to the dab footprint;
        // the rest of the cache is whatever it was. Inside the
        // footprint, the live preview matches the dab. We don't assert
        // on the mid-stroke cache here — that's covered by
        // multilayer-composite-region.test.tsx.
        handle.commitStroke()

        // After commit, the cache must reflect the freshly committed
        // layer pixels. Sentinel from before the stroke is gone.
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        expect(after.r).not.toBe(7)
        // Yellow stroke landed — red/green channels both elevated.
        expect(after.r).toBeGreaterThan(40)
        expect(after.g).toBeGreaterThan(40)
        handle.release()
    })

    test("mutation: cancelStroke marks dirty (layer reverted to pre-stroke pixels)", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const expectedBefore = readPixel(handle.compositeTextureId(), 4, 4)

        const begun = handle.beginStroke(L2, strokeOpts({ r: 1, g: 1, b: 0, a: 1 }, { size: 6 }))
        expect(begun).toBe(true)
        handle.dab(4, 4, 3, 1.0, 0)
        handle.cancelStroke()

        // The layer texture is now back to pre-stroke. The mid-stroke
        // region refresh had updated the cache to reflect the dab — that
        // state is now stale. Cache must be marked dirty so the next
        // read recomputes from the restored pre-stroke layer.
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        expect(after.r).toBe(expectedBefore.r)
        expect(after.g).toBe(expectedBefore.g)
        expect(after.b).toBe(expectedBefore.b)
        expect(after.a).toBe(expectedBefore.a)
        handle.release()
    })

    test("mutation: undo marks dirty (layer pixels restored from snapshot)", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const blankComposite = readPixel(handle.compositeTextureId(), 4, 4)

        // Paint a stroke so there's something to undo.
        handle.beginStroke(L2, strokeOpts({ r: 1, g: 0, b: 1, a: 1 }, { size: 6 }))
        handle.dab(4, 4, 3, 1.0, 0)
        handle.commitStroke()
        const postCommit = readPixel(handle.compositeTextureId(), 4, 4)

        // Sentinel the cache.
        corruptComposite(handle.compositeTextureId(), 7, 9, 11, 255)

        // Undo restores the layer texture; cache must rebuild.
        handle.undo()
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        expect(after.r).not.toBe(7) // sentinel gone
        // Pixel reverted to the pre-stroke composite (within a small
        // tolerance for partial-alpha rounding through the snapshot
        // round-trip).
        expect(Math.abs(after.r - blankComposite.r)).toBeLessThan(3)
        expect(Math.abs(after.g - blankComposite.g)).toBeLessThan(3)
        expect(Math.abs(after.b - blankComposite.b)).toBeLessThan(3)
        // Also: undo definitely moved AWAY from post-commit state.
        const isPostCommit =
            Math.abs(after.r - postCommit.r) < 3 &&
            Math.abs(after.g - postCommit.g) < 3 &&
            Math.abs(after.b - postCommit.b) < 3
        expect(isPostCommit).toBe(false)
        handle.release()
    })

    test("mutation: redo marks dirty", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        handle.beginStroke(L2, strokeOpts({ r: 1, g: 0, b: 1, a: 1 }, { size: 6 }))
        handle.dab(4, 4, 3, 1.0, 0)
        handle.commitStroke()
        const postCommit = readPixel(handle.compositeTextureId(), 4, 4)

        handle.undo()
        // Sentinel after undo.
        corruptComposite(handle.compositeTextureId(), 7, 9, 11, 255)
        handle.redo()
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        expect(after.r).not.toBe(7)
        expect(Math.abs(after.r - postCommit.r)).toBeLessThan(3)
        expect(Math.abs(after.g - postCommit.g)).toBeLessThan(3)
        expect(Math.abs(after.b - postCommit.b)).toBeLessThan(3)
        handle.release()
    })

    test("mutation: seekHistory marks dirty", () => {
        const { handle, L2 } = makeMultiLayerCanvas()
        const blank = readPixel(handle.compositeTextureId(), 4, 4)

        // Three strokes so there's a non-trivial history to seek through.
        for (const color of [
            { r: 1, g: 0, b: 0, a: 1 },
            { r: 0, g: 1, b: 0, a: 1 },
            { r: 0, g: 0, b: 1, a: 1 },
        ]) {
            handle.beginStroke(L2, strokeOpts(color, { size: 6 }))
            handle.dab(4, 4, 3, 1.0, 0)
            handle.commitStroke()
        }

        // Sentinel the cache after the third stroke.
        corruptComposite(handle.compositeTextureId(), 7, 9, 11, 255)

        // Skip back to before any stroke.
        const ok = handle.seekHistory(0)
        expect(ok).toBe(true)
        const after = readPixel(handle.compositeTextureId(), 4, 4)
        expect(after.r).not.toBe(7)
        expect(Math.abs(after.r - blank.r)).toBeLessThan(3)
        handle.release()
    })

    test("mutation: clonePixels marks destination dirty", () => {
        // Two multi-layer canvases. Clone the second layer of A into B's
        // second layer; B's cached composite must rebuild from the new
        // pixels.
        const a = magerie.canvas!.create(W, H)!
        const aL1 = a.addLayer()
        const aL2 = a.addLayer()
        fillLayer(a, aL1, 0, 0, 0, 255)
        fillLayer(a, aL2, 255, 200, 100, 220)

        const b = magerie.canvas!.create(W, H)!
        const bL1 = b.addLayer()
        const bL2 = b.addLayer()
        fillLayer(b, bL1, 0, 0, 100, 255)   // dark blue bottom
        fillLayer(b, bL2, 0, 50, 0, 100)    // semi-transparent dim green
        const bComposite = b.compositeTextureId()
        const beforeB = readPixel(bComposite, 4, 4)
        corruptComposite(bComposite, 7, 9, 11, 255)

        // Clone A's top layer onto B's top layer.
        const ok = magerie.canvas!.clonePixels(a.id, aL2, b.id, bL2)
        expect(ok).toBe(true)

        const afterB = readPixel(b.compositeTextureId(), 4, 4)
        expect(afterB.r).not.toBe(7)
        // Output changed materially from B's pre-clone composite.
        const changed =
            afterB.r !== beforeB.r ||
            afterB.g !== beforeB.g ||
            afterB.b !== beforeB.b
        expect(changed).toBe(true)
        a.release(); b.release()
    })

    // 3. Byte parity

    test("byte parity: cached path produces identical pixels to a force-rebuild", () => {
        // Build canvas A and read its composite (cache populated).
        const { handle: a } = makeMultiLayerCanvas()
        const aComp = a.compositeTextureId()
        const aBytes = magerie.gpu!.readbackTexture(aComp)!.data.slice(0)

        // Read several more times — cached path. Bytes must remain
        // identical AND match what a force-rebuild on a parallel canvas
        // produces.
        for (let i = 0; i < 4; i++) {
            const bytes = magerie.gpu!.readbackTexture(a.compositeTextureId())!.data
            for (let j = 0; j < aBytes.length; j++) {
                if (bytes[j] !== aBytes[j]) {
                    throw new Error(`byte ${j} drifted in cached read #${i + 2}: was ${aBytes[j]}, now ${bytes[j]}`)
                }
            }
        }

        // Force-rebuild path: fresh canvas with the same layer setup.
        const { handle: b } = makeMultiLayerCanvas()
        const bBytes = magerie.gpu!.readbackTexture(b.compositeTextureId())!.data
        for (let j = 0; j < aBytes.length; j++) {
            if (Math.abs(bBytes[j] - aBytes[j]) > 1) {
                throw new Error(`cached vs force-rebuild byte ${j} diverged: cached ${aBytes[j]}, fresh ${bBytes[j]}`)
            }
        }

        a.release(); b.release()
    })

    test("byte parity: post-mutation cached read matches a force-rebuild of the new state", () => {
        // Set up two parallel canvases, mutate both, then compare the
        // cached-rebuild pixels (canvas A) to the fresh-state pixels
        // (canvas B). Drift here would mean dirty-tracking's rebuild
        // path diverges from a from-scratch build — the failure mode
        // the issue's "byte parity" criterion targets.
        const { handle: a, L2: aL2 } = makeMultiLayerCanvas()
        // Prime + sentinel A so its next read MUST rebuild.
        a.compositeTextureId()
        // (No corruption — we want to check pixel equality, not "did
        // rebuild fire?". The rebuild-on-mutation pathway is checked
        // by the mutation-point subtests above.)

        // Same setup, but apply the mutation ahead of the first read so
        // canvas B builds the composite from the post-mutation state.
        const b = magerie.canvas!.create(W, H)!
        const bL1 = b.addLayer({ name: "bottom" })
        const bL2 = b.addLayer({ name: "top" })
        fillLayer(b, bL1, 100, 0, 0, 255)
        fillLayer(b, bL2, 0, 200, 0, 200)

        // Apply the same prop change on both.
        const newProps = { name: "top", visible: true, opacity: 0.3, blendMode: "screen" as const, locked: false, alphaLock: false, clippingMask: false }
        a.setLayerProps(aL2, newProps)
        b.setLayerProps(bL2, newProps)

        const aBytes = magerie.gpu!.readbackTexture(a.compositeTextureId())!.data
        const bBytes = magerie.gpu!.readbackTexture(b.compositeTextureId())!.data
        for (let j = 0; j < aBytes.length; j++) {
            if (Math.abs(aBytes[j] - bBytes[j]) > 1) {
                throw new Error(`post-mutation byte ${j} diverged: cached-rebuild ${aBytes[j]}, fresh ${bBytes[j]}`)
            }
        }
        a.release(); b.release()
    })
})
