// A stroke commits over its padded bounds, not the whole canvas (brush
// engine review 2026-10-11, finding A).
//
// CommitStroke used to blend the stroke onto the layer over the WHOLE canvas
// and then mark the cached composite dirty, so the next read rebuilt every
// layer over the whole canvas too: two full-canvas passes per pen lift
// (140-152 ms of GPU a stroke at 4096^2 on the Windows box). Outside the
// stroke's padded bounds both passes only rewrite the values already there,
// so the commit now writes that rect and refreshes the composite in the same
// rect. These tests hold both halves, for every mode:
//   - the commit touches the padded bounds, and the composite catches up in
//     place ("region"), not by a full rebuild;
//   - the layer AND the composite are byte for byte what the full-canvas
//     commit produces (setFullCommitForTests, the old path, on a twin canvas),
//     and the region-refreshed composite equals its own full rebuild.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SIZE = 512

function read(tex: string): Uint8Array {
    return magerie.gpu!.readbackTexture(tex)!.data.slice()
}

function firstDiff(a: Uint8Array, b: Uint8Array): string {
    if (a.length !== b.length) return `length ${a.length} vs ${b.length}`
    let n = 0, first = -1
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; if (first < 0) first = i }
    if (n === 0) return "identical"
    const px = first >> 2
    return `${n} bytes differ, first at (${px % SIZE},${Math.floor(px / SIZE)})`
}

function stroke(handle: Handle, layer: string, opts: CanvasStrokeOpts,
                pts: [number, number][], radius: number) {
    expect(handle.beginStroke(layer, opts)).toBe(true)
    for (const [x, y] of pts) handle.dab(x, y, radius, 1, 0, true)
    handle.commitStroke()
}

const line = (x0: number, y0: number, x1: number, y1: number, n = 40): [number, number][] =>
    Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n])

const base = (r: number, g: number, b: number): CanvasStrokeOpts => ({
    size: 30, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r, g, b, a: 1 },
})

/** Two busy layers, the top one at reduced opacity so the canvas keeps a
 *  cached composite (one opaque Normal layer returns its own texture). The
 *  strokes under test land on the bottom layer, under the top one. */
function busyCanvas(): { handle: Handle; layer: string } {
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    const layer = handle.addLayer()
    stroke(handle, layer, base(0.9, 0.2, 0.1), line(20, 60, 490, 120), 40)
    stroke(handle, layer, base(0.1, 0.5, 0.9), line(40, 400, 470, 300), 50)
    stroke(handle, layer, base(0.2, 0.8, 0.3), line(250, 20, 260, 490), 30)
    stroke(handle, layer, base(0.95, 0.9, 0.2), line(60, 250, 450, 260), 20)
    const top = handle.addLayer()
    stroke(handle, top, base(0.3, 0.3, 0.9), line(100, 150, 400, 380), 35)
    expect(handle.setLayerProps(top, { opacity: 0.6 })).toBe(true)
    return { handle, layer }
}

const MODES: { name: string; opts: CanvasStrokeOpts; pad: number }[] = [
    { name: "normal", opts: base(0.6, 0.1, 0.6), pad: 4 },
    { name: "multiply at half opacity", opts: { ...base(0.6, 0.1, 0.6), blendMode: "multiply", opacity: 0.5 }, pad: 4 },
    { name: "erase", opts: { ...base(0, 0, 0), blendMode: "erase", opacity: 0.7 }, pad: 4 },
    { name: "alpha lock", opts: { ...base(0.6, 0.1, 0.6), alphaLock: true }, pad: 4 },
    { name: "wet blur", opts: { ...base(0.6, 0.1, 0.6), wetBlur: 0.6 }, pad: 16 },
    { name: "wet edges", opts: { ...base(0.6, 0.1, 0.6), opacity: 0.7, wetEdges: 0.8 }, pad: 16 },
    { name: "burnt edges", opts: { ...base(0.6, 0.1, 0.6), opacity: 0.7, burntEdges: 0.8 }, pad: 16 },
    { name: "smudge", opts: { ...base(0, 0, 0), blendMode: "smudge" }, pad: 16 },
    { name: "clone", opts: { ...base(0, 0, 0), blendMode: "clone", cloneOffsetX: 120, cloneOffsetY: -90 }, pad: 16 },
    { name: "heal", opts: { ...base(0, 0, 0), blendMode: "heal", cloneOffsetX: 120, cloneOffsetY: -90 }, pad: 16 },
    { name: "seamless heal", opts: { ...base(0, 0, 0), blendMode: "heal", healSeamless: true, cloneOffsetX: 120, cloneOffsetY: -90 }, pad: 16 },
    { name: "wet mix pull", opts: { ...base(0.6, 0.1, 0.6), pull: 0.7, wetMixBlur: 0.5 }, pad: 16 },
]

// A short stroke well inside the canvas: dab bbox x 182..318, y 202..268.
const PTS = line(200, 220, 300, 250)
const RADIUS = 18

// Smudge reads its source (the same offset from the previous dab) from the
// texture it writes, in one dispatch, so where a dab's source and destination
// disks overlap, the result depends on GPU thread order: two canvases given
// the same stroke can differ under load (a 4-shard run, 300 bytes; alone
// they match). That is a smudge bug (#780), not a commit one: these tests
// are about the commit bounds, so their twins must compute the same stroke,
// and smudge dabs are spaced wider than the diameter (same endpoints, so the
// same bounds). The spacing does NOT mean smudge is deterministic.
const pointsFor = (mode: { opts: CanvasStrokeOpts }, pts: (n?: number) => [number, number][]) =>
    pts(mode.opts.blendMode === "smudge" ? 2 : undefined)
const ptsMain = (n?: number) => line(200, 220, 300, 250, n)

describe("paint commit: a stroke commits over its padded bounds (review finding A)", () => {
    for (const mode of MODES) {
        test(`${mode.name}: commits its padded bounds, refreshes the composite there, byte-exact to the full commit`, () => {
            const bounded = busyCanvas()
            const full = busyCanvas()
            try {
                full.handle.setFullCommitForTests(true)
                // A clean composite cache on both, as on a board that has drawn.
                bounded.handle.compositeTextureId()
                full.handle.compositeTextureId()
                const before = read(bounded.handle.layerTextureId(bounded.layer))

                stroke(bounded.handle, bounded.layer, mode.opts, pointsFor(mode, ptsMain), RADIUS)
                stroke(full.handle, full.layer, mode.opts, pointsFor(mode, ptsMain), RADIUS)

                // Liveness: the stroke changed the layer.
                const after = read(bounded.handle.layerTextureId(bounded.layer))
                expect(firstDiff(before, after) !== "identical").toBe(true)

                // The commit wrote the padded dab bbox, and the composite caught up there.
                const s = bounded.handle.commitStatsForTests()!
                expect(s.composite).toBe("region")
                expect(s.x).toBe(Math.floor(200 - RADIUS) - mode.pad)
                expect(s.y).toBe(Math.floor(220 - RADIUS) - mode.pad)
                expect(s.w).toBe(Math.ceil(100 + 2 * RADIUS) + 2 * mode.pad)
                expect(s.h).toBe(Math.ceil(30 + 2 * RADIUS) + 2 * mode.pad)
                // The reference took the whole canvas and a lazy rebuild.
                const r = full.handle.commitStatsForTests()!
                expect([r.x, r.y, r.w, r.h, r.composite]).toEqual([0, 0, SIZE, SIZE, "lazy"])

                // Byte for byte what the whole-canvas commit produced.
                expect(firstDiff(after, read(full.handle.layerTextureId(full.layer)))).toBe("identical")
                const comp = read(bounded.handle.compositeTextureId())
                expect(firstDiff(comp, read(full.handle.compositeTextureId()))).toBe("identical")
                // And the region refresh equals a full rebuild of the same canvas.
                bounded.handle.markCompositeDirty()
                expect(firstDiff(read(bounded.handle.compositeTextureId()), comp)).toBe("identical")
            } finally {
                bounded.handle.release()
                full.handle.release()
            }
        })
    }

    test("a dirty composite cache stays dirty for one full rebuild, and still matches", () => {
        const bounded = busyCanvas()
        const full = busyCanvas()
        try {
            full.handle.setFullCommitForTests(true)
            bounded.handle.compositeTextureId()
            full.handle.compositeTextureId()
            // A layer prop change mid-stroke leaves the cache dirty at the
            // commit (a dirty cache at pen-down is rebuilt by the first dab).
            for (const c of [bounded, full]) {
                expect(c.handle.beginStroke(c.layer, base(0.6, 0.1, 0.6))).toBe(true)
                for (const [x, y] of PTS) c.handle.dab(x, y, RADIUS, 1, 0, true)
                expect(c.handle.setLayerProps(c.handle.listLayers()[1], { opacity: 0.4 })).toBe(true)
                c.handle.commitStroke()
            }
            const s = bounded.handle.commitStatsForTests()!
            // Liveness: the commit still took the bounds, only the composite deferred.
            expect(s.w * s.h).toBeLessThan(SIZE * SIZE / 8)
            expect(s.composite).toBe("lazy")
            expect(firstDiff(read(bounded.handle.compositeTextureId()),
                             read(full.handle.compositeTextureId()))).toBe("identical")
        } finally {
            bounded.handle.release()
            full.handle.release()
        }
    })

    // QuickShape's live edit clears the stroke and re-stamps it elsewhere: the
    // commit's bounds are the re-stamp's only, so the cleared ink's region
    // must already be back at the pre-stroke pixels (ClearStrokeLayer's wipe).
    for (const mode of MODES.filter(m => ["normal", "wet edges", "smudge", "wet mix pull"].includes(m.name))) {
        test(`${mode.name}: ink cleared mid-stroke and re-stamped elsewhere leaves nothing behind`, () => {
            const bounded = busyCanvas()
            const full = busyCanvas()
            try {
                full.handle.setFullCommitForTests(true)
                bounded.handle.compositeTextureId()
                full.handle.compositeTextureId()
                for (const c of [bounded, full]) {
                    expect(c.handle.beginStroke(c.layer, mode.opts)).toBe(true)
                    for (const [x, y] of pointsFor(mode, n => line(80, 420, 160, 440, n))) c.handle.dab(x, y, RADIUS, 1, 0, true)
                    c.handle.clearStrokeLayer()
                    for (const [x, y] of pointsFor(mode, ptsMain)) c.handle.dab(x, y, RADIUS, 1, 0, true)
                    c.handle.commitStroke()
                }
                const s = bounded.handle.commitStatsForTests()!
                // Liveness: the commit took the re-stamp's bounds only.
                expect([s.x, s.y, s.composite]).toEqual([Math.floor(200 - RADIUS) - mode.pad, Math.floor(220 - RADIUS) - mode.pad, "region"])
                expect(firstDiff(read(bounded.handle.layerTextureId(bounded.layer)),
                                 read(full.handle.layerTextureId(full.layer)))).toBe("identical")
                expect(firstDiff(read(bounded.handle.compositeTextureId()),
                                 read(full.handle.compositeTextureId()))).toBe("identical")
            } finally {
                bounded.handle.release()
                full.handle.release()
            }
        })
    }

    test("strokes at the canvas edge clamp the rect, and stay byte-exact", () => {
        const bounded = busyCanvas()
        const full = busyCanvas()
        try {
            full.handle.setFullCommitForTests(true)
            bounded.handle.compositeTextureId()
            full.handle.compositeTextureId()
            const pts = line(-10, 5, 60, -8)
            stroke(bounded.handle, bounded.layer, base(0.6, 0.1, 0.6), pts, RADIUS)
            stroke(full.handle, full.layer, base(0.6, 0.1, 0.6), pts, RADIUS)
            const s = bounded.handle.commitStatsForTests()!
            expect([s.x, s.y]).toEqual([0, 0])
            expect(s.w).toBe(Math.ceil(60 + RADIUS) + 4)
            expect(s.h).toBe(Math.ceil(5 + RADIUS) + 4)
            expect(s.composite).toBe("region")
            expect(firstDiff(read(bounded.handle.layerTextureId(bounded.layer)),
                             read(full.handle.layerTextureId(full.layer)))).toBe("identical")
            expect(firstDiff(read(bounded.handle.compositeTextureId()),
                             read(full.handle.compositeTextureId()))).toBe("identical")
        } finally {
            bounded.handle.release()
            full.handle.release()
        }
    })
})
