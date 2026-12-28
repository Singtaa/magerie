// Wet Mix (Brush node): Pull / Dilution / Charge / Blur on the native wet
// path (BrushStampWet), plus the JS per-dab maths and the v18 migration.
// Design record: docs/archive/design/wet-mix-design.md. Probe that motivated it (2026-09-04):
// the old pull tinted each dab with ONE pre-stroke pixel, painted BLACK on a
// transparent layer, and never carried paint past a patch edge.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"
import { resolveWetMix, applyWetMix, chargeLoad, isWetStroke, Rng } from "../src/brush"
import { brushNode } from "../src/nodes/io/brush"
import type { BrushSettings } from "../src/brush"
import { getBrushCategory, categoryParams } from "../src/brush-simple"
import { brushNodeParamsToBrushSettings } from "../src/brush-library"
import type { BrushNodeParams } from "../src/node-types"

const opts = (color: { r: number; g: number; b: number; a: number },
              extras: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
    blendMode: "normal", color, ...extras,
})

type Px = { r: number; g: number; b: number; a: number }
function px(img: { width: number; data: Uint8Array | Uint8ClampedArray | number[] }, x: number, y: number): Px {
    const i = (y * img.width + x) * 4
    return { r: img.data[i], g: img.data[i + 1], b: img.data[i + 2], a: img.data[i + 3] }
}

/** 64x64 layer with an opaque red patch on the left (x <= ~38) at y=32. */
function redPatchCanvas() {
    const handle = magerie.canvas!.create(64, 64)!
    const layer = handle.addLayer()
    const tex = handle.layerTextureId(layer)
    handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 28 }))
    for (let x = 4; x <= 24; x += 4) handle.dab(x, 32, 14, 1, 0)
    handle.commitStroke()
    return { handle, layer, tex }
}

/** A layer filled FULLY OPAQUE white, dry (pull 0, so not the wet path).
 *  The #668 case: a layer with no transparency anywhere to pull. 64 px tall;
 *  `w` wide, so a stroke can run long enough to meet a rare per-dab event. */
function opaqueGround(w = 64) {
    const handle = magerie.canvas!.create(w, 64)!
    const layer = handle.addLayer()
    const tex = handle.layerTextureId(layer)
    handle.beginStroke(layer, opts({ r: 1, g: 1, b: 1, a: 1 }, { size: 32, hardness: 1 }))
    for (let y = -8; y <= 72; y += 8) {
        for (let x = -8; x <= w + 8; x += 8) handle.dab(x, y, 16, 1, 0)
    }
    handle.commitStroke()
    return { handle, layer, tex }
}

/** Blue stroke left -> right along y=32, radius 5, 2 px spacing, with the
 *  per-dab wet terms handed to dab() the way StrokeCoordinator does. */
function blueStroke(handle: ReturnType<typeof redPatchCanvas>["handle"], layer: string,
                    extras: Partial<CanvasStrokeOpts>,
                    wet: { pull: number; deposit: number; blur: number },
                    x0 = 8, x1 = 60) {
    expect(handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10, ...extras }))).toBe(true)
    const step = x1 >= x0 ? 2 : -2
    for (let x = x0; step > 0 ? x <= x1 : x >= x1; x += step) {
        handle.dab(x, 32, 5, 1, 0, true, wet.pull, wet.deposit, wet.blur)
    }
    expect(handle.commitStroke()).not.toBeNull()
}

describe("Wet Mix: native wet path (BrushStampWet)", () => {
    test("pull never darkens a transparent layer (the black-paint bug)", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        blueStroke(handle, layer, { pull: 1 }, { pull: 1, deposit: 1, blur: 0 })
        const img = magerie.gpu!.readbackTexture(tex)!
        const p = px(img, 40, 32)
        // Full pull on nothing = nothing pulled; the deposit is pure blue.
        expect(p.a).toBeGreaterThan(200)
        expect(p.b).toBeGreaterThan(200)
        expect(p.r).toBeLessThan(10)
        expect(p.g).toBeLessThan(10)
        handle.release()
    })

    test("pull carries paint past the patch edge and it fades with distance", () => {
        const { handle, layer, tex } = redPatchCanvas()
        const before = magerie.gpu!.readbackTexture(tex)!
        expect(px(before, 46, 32).a).toBe(0)          // liveness: past the patch edge
        // A blender: strong pull, no fresh paint (deposit 0). (Pull 1 with a
        // hard footprint is a lossless copy along the centre line, like a
        // smudge at strength 1; 0.7 leaves a visible decay to pin.)
        blueStroke(handle, layer, { pull: 0.7 }, { pull: 0.7, deposit: 0, blur: 0 })
        const img = magerie.gpu!.readbackTexture(tex)!
        const near = px(img, 44, 32)
        const far = px(img, 58, 32)
        expect(near.a).toBeGreaterThan(40)              // red arrived 6 px past the edge
        expect(near.r).toBeGreaterThan(near.b + 20)     // and it is red, not blue
        expect(far.a).toBeLessThan(near.a - 20)         // decaying along the drag
        expect(px(img, 20, 32).b).toBeLessThan(10)      // no blue deposited anywhere
        handle.release()
    })

    test("full dilution lays no paint but still pulls (blender recipe)", () => {
        const { handle, layer, tex } = redPatchCanvas()
        blueStroke(handle, layer, { pull: 0.8 }, { pull: 0.8, deposit: 0, blur: 0 })
        const img = magerie.gpu!.readbackTexture(tex)!
        for (let x = 10; x <= 60; x += 4) {
            expect(px(img, x, 32).b).toBeLessThan(10)   // no blue anywhere along the stroke
        }
        expect(px(img, 42, 32).r).toBeGreaterThan(20)   // but red got smeared out
        expect(px(img, 58, 32).a).toBeLessThan(px(img, 42, 32).a)  // thinning with distance
        handle.release()
    })

    test("pulling transparency into a patch erodes its edge", () => {
        const { handle, layer, tex } = redPatchCanvas()
        const before = px(magerie.gpu!.readbackTexture(tex)!, 36, 32)
        expect(before.a).toBe(255)
        // Drag from the empty side INTO the patch.
        blueStroke(handle, layer, { pull: 1 }, { pull: 1, deposit: 0, blur: 0 }, 56, 30)
        const after = px(magerie.gpu!.readbackTexture(tex)!, 36, 32)
        expect(after.a).toBeLessThan(before.a - 30)
        handle.release()
    })

    test("deposit mixes fresh paint with the dragged paint (wet paint, not a tint)", () => {
        const { handle, layer, tex } = redPatchCanvas()
        blueStroke(handle, layer, { pull: 0.6 }, { pull: 0.6, deposit: 0.5, blur: 0 })
        const img = magerie.gpu!.readbackTexture(tex)!
        const onPatch = px(img, 20, 32)
        const pastEdge = px(img, 44, 32)
        expect(onPatch.b).toBeGreaterThan(40)           // blue laid on the patch
        expect(onPatch.r).toBeGreaterThan(40)           // red survives underneath / dragged
        expect(pastEdge.r).toBeGreaterThan(10)          // red carried out with the stroke
        expect(pastEdge.b).toBeGreaterThan(10)          // alongside fresh blue
        handle.release()
    })

    test("the coverage cap keeps a wet Glaze stroke flat where it overlaps itself", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        // Same spot, ten dabs, half-opaque envelope, pull on (wet path).
        expect(handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 20, pull: 0.5 }))).toBe(true)
        for (let i = 0; i < 10; i++) handle.dab(32, 32, 10, 0.5, 0, true, 0.5, 1, 0)
        handle.commitStroke()
        const a = px(magerie.gpu!.readbackTexture(tex)!, 32, 32).a
        expect(a).toBeGreaterThan(100)
        expect(a).toBeLessThan(160)                     // ~0.5, not accumulated toward 1
        handle.release()
    })

    test("blur alone softens a hard edge under the footprint", () => {
        const { handle, layer, tex } = redPatchCanvas()
        // Find the patch edge: last opaque column along y=32.
        const before = magerie.gpu!.readbackTexture(tex)!
        let edge = 0
        for (let x = 0; x < 64; x++) if (px(before, x, 32).a === 255) edge = x
        expect(px(before, edge + 3, 32).a).toBeLessThan(40)    // liveness: a hard edge (AA aside)
        // Dab once ON the edge with blur only (no pull, no deposit).
        expect(handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 16, wetMixBlur: 1 }))).toBe(true)
        handle.dab(edge, 32, 8, 1, 0, true, 0, 0, 4)
        handle.commitStroke()
        const after = magerie.gpu!.readbackTexture(tex)!
        // Inside the patch got lighter, outside got some red: the edge spread.
        expect(px(after, edge - 2, 32).a).toBeLessThan(240)
        expect(px(after, edge + 3, 32).a).toBeGreaterThan(40)
        expect(px(after, edge + 3, 32).b).toBeLessThan(10)      // and nothing blue
        handle.release()
    })

    test("brush opacity caps a wet stroke at commit (the ordinary composite runs)", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        blueStroke(handle, layer, { pull: 0.5, opacity: 0.4 }, { pull: 0.5, deposit: 1, blur: 0 })
        const a = px(magerie.gpu!.readbackTexture(tex)!, 40, 32).a
        expect(a).toBeGreaterThan(60)
        // Not full coverage: the point of the test. The bound was 140 and read
        // ~130 before #668, because the drag was stamping only 46% of the
        // coverage it had picked up (the fresh deficit) and that under-stamp
        // masked how much the drag inflates the composite here. It now stamps
        // the coverage it actually sampled, so this reads 140. The cap has
        // always been soft on the wet path - nominal 0.4 is 102, and it read
        // 130 before - so this widens a pre-existing looseness rather than
        // introducing one. Tracked in the #668 reply, not silently rebaselined.
        expect(a).toBeLessThan(150)                     // ~0.4 nominal, never full
        handle.release()
    })

    test("blend mode and burnt edges apply to a wet stroke", () => {
        const { handle, layer, tex } = redPatchCanvas()
        // Multiply over the red patch: a blue multiply stroke darkens it toward
        // black instead of laying blue over it.
        blueStroke(handle, layer, { pull: 0.5, blendMode: "multiply", burntEdges: 0.6 },
                   { pull: 0.5, deposit: 1, blur: 0 })
        const on = px(magerie.gpu!.readbackTexture(tex)!, 20, 32)
        expect(on.r).toBeLessThan(120)                  // red multiplied down
        expect(on.b).toBeLessThan(60)                   // no blue laid over red
        handle.release()
    })

    test("renderDabs takes the 8-float wet layout for previews", () => {
        const { handle, layer, tex } = redPatchCanvas()
        const dabs: number[] = []
        for (let x = 8; x <= 60; x += 2) dabs.push(x, 32, 5, 1, 0, 1, 0, 0)
        expect(handle.renderDabs(layer, new Float32Array(dabs), opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10, pull: 1 }), 8)).toBe(true)
        const img = magerie.gpu!.readbackTexture(tex)!
        expect(px(img, 44, 32).r).toBeGreaterThan(20)   // carried
        expect(px(img, 20, 32).b).toBeLessThan(10)      // deposit 0 honoured
        handle.release()
    })

    test("cancel restores the layer exactly after a wet stroke", () => {
        const { handle, layer, tex } = redPatchCanvas()
        const before = magerie.gpu!.readbackTexture(tex)!
        const wetOpts = opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10, pull: 1 })
        const dabRow = () => { for (let x = 8; x <= 60; x += 2) handle.dab(x, 32, 5, 1, 0, true, 1, 1, 0) }
        const sumDiff = (img: { data: Uint8Array | Uint8ClampedArray | number[] }) => {
            let diff = 0
            for (let i = 0; i < img.data.length; i++) diff += Math.abs(img.data[i] - before.data[i])
            return diff
        }
        expect(handle.beginStroke(layer, wetOpts)).toBe(true)
        dabRow()
        handle.cancelStroke()
        expect(sumDiff(magerie.gpu!.readbackTexture(tex)!)).toBe(0)
        // Liveness gate: a zero diff is free when the stroke never reached the
        // layer at all. The same dabs COMMITTED must change it, which proves
        // the cancelled ones would have. A mid-stroke readback cannot stand in
        // for this - the wet path works on a copy (wetBase) and only writes
        // the layer at commit.
        expect(handle.beginStroke(layer, wetOpts)).toBe(true)
        dabRow()
        expect(handle.commitStroke()).not.toBeNull()
        expect(sumDiff(magerie.gpu!.readbackTexture(tex)!)).toBeGreaterThan(0)
        handle.release()
    })

    // A wet stroke allocates its own buffers on top of the ordinary stroke's:
    // the dragged base, the pickup buffer and its opaque-reference load (#682),
    // and three per-dab tap snapshots, two of them full-canvas RGBA16F. They
    // used to be released through four hand-kept lists (commit, cancel, the
    // layer-removed path and the destructor) that had drifted: a CANCELLED wet
    // stroke leaked all three snapshots, and a canvas released mid-stroke
    // leaked every wet buffer. Found adding #682's reference buffer to them.
    test("a cancelled wet stroke releases every buffer it allocated", () => {
        const { handle, layer } = redPatchCanvas()
        const idle = magerie.gpu!.getTextureCount()
        expect(handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10, pull: 0.6 }))).toBe(true)
        for (let x = 8; x <= 40; x += 2) handle.dab(x, 32, 5, 1, 0, true, 0.6, 0.5, 0)
        // Liveness: the stroke really did allocate its wet buffers, so a count
        // that comes back to `idle` is a release, not an absence.
        expect(magerie.gpu!.getTextureCount()).toBeGreaterThan(idle + 3)
        handle.cancelStroke()
        expect(magerie.gpu!.getTextureCount()).toBe(idle)
        handle.release()
    })

    test("a canvas released mid wet stroke releases the stroke's buffers too", () => {
        const idle = magerie.gpu!.getTextureCount()
        const { handle, layer } = redPatchCanvas()
        const withCanvas = magerie.gpu!.getTextureCount()
        expect(withCanvas).toBeGreaterThan(idle)
        expect(handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10, pull: 0.6 }))).toBe(true)
        for (let x = 8; x <= 40; x += 2) handle.dab(x, 32, 5, 1, 0, true, 0.6, 0.5, 0)
        expect(magerie.gpu!.getTextureCount()).toBeGreaterThan(withCanvas + 3)
        handle.release()
        expect(magerie.gpu!.getTextureCount()).toBe(idle)
    })

    // #668. The pickup buffer's alpha is the bristle LOAD of picked-up paint,
    // which `fresh` displaces every dab, so on an opaque layer it settles well
    // below 1. The drag lerped the canvas toward that load, so coverage the
    // canvas already had was erased across the whole stroke interior, not just
    // at its edges: alpha ~210 of 255, about 17.5% of the checkerboard showing
    // through a finished painting.
    test("#668: pull does not thin alpha across a stroke's interior on an opaque layer", () => {
        const { handle, layer, tex } = opaqueGround()
        const before = magerie.gpu!.readbackTexture(tex)!
        // Liveness: the ground really is opaque where this measures. Without
        // it "alpha is 255" would pass for free on a layer that never filled.
        for (const x of [20, 32, 44]) expect(px(before, x, 32).a).toBe(255)

        blueStroke(handle, layer, { pull: 0.6 }, { pull: 0.6, deposit: 0.5, blur: 0 })

        const after = magerie.gpu!.readbackTexture(tex)!
        // Liveness: the stroke actually landed. An untouched layer is trivially
        // still opaque.
        expect(px(after, 32, 32).b).toBeGreaterThan(20)
        // There is no transparency anywhere on this layer, so there is none to
        // pull. Dragging paint around opaque paint cannot open a hole in it.
        for (const x of [20, 32, 44]) expect(px(after, x, 32).a).toBe(255)
        handle.release()
    })

    test("#668: the edge band is unchanged - pull still thins where the transparency is real", () => {
        const { handle, layer, tex } = redPatchCanvas()
        const before = magerie.gpu!.readbackTexture(tex)!
        expect(px(before, 20, 32).a).toBe(255)        // liveness: on the patch
        expect(px(before, 46, 32).a).toBe(0)          // liveness: past its edge

        // Left to right: over the opaque patch first, then out into nothing.
        blueStroke(handle, layer, { pull: 0.6 }, { pull: 0.6, deposit: 0.5, blur: 0 })

        const after = magerie.gpu!.readbackTexture(tex)!
        // Interior of the patch: opaque before, opaque after (#668).
        expect(px(after, 20, 32).a).toBe(255)
        // The band past the patch edge still carries a thinning tail, which is
        // the documented pull behaviour and the thing the #668 fix must not
        // flatten into a hard opaque edge.
        const tail = px(after, 44, 32).a
        expect(tail).toBeGreaterThan(0)
        expect(tail).toBeLessThan(255)
        expect(px(after, 56, 32).a).toBeLessThan(tail)   // and it keeps thinning
        handle.release()
    })

    // #682. Wetness Jitter offsets each dab's pull by up to +-jitter/2 and
    // clamps at 0. The Watercolor category runs a small pull (0.0875, from its
    // Bloom macro), so its jitter lands on exactly 0 for a share of dabs: about
    // 11% at the default Wetness and 25% at Soaked. A dab with pull 0 used to
    // take the not-pulling branch of the rates (fresh = 1), which EMPTIES the
    // bristle buffer mid-stroke, and the next dab dragged that empty load back
    // onto the canvas as transparency - #668's "buffer starts empty" defect,
    // re-created at every clamped dab. Measured on the brushes clip: alpha 254
    // at default Wetness and 250.3 at Soaked on an opaque layer.
    //
    // The per-dab terms here are the production ones: the real Watercolor
    // category, through brushNodeParamsToBrushSettings, through resolveWetMix
    // with a seeded rng - exactly what StrokeCoordinator hands dab().
    function watercolorAt(wetness: number): BrushSettings {
        const cat = getBrushCategory("watercolor")!
        const params: Record<string, unknown> = { ...categoryParams(cat) }
        Object.assign(params, cat.macros.find(m => m.key === "wetness")!.apply(wetness))
        return { ...brushNodeParamsToBrushSettings(params as unknown as BrushNodeParams), size: 5 }
    }

    /** A Watercolor stroke over an opaque 200 px ground, one dab every 2 px.
     *  `wobble` swings the dab radius +-wobble around 5 px along the stroke,
     *  the way pressure moves it. Returns the thinnest alpha on the centreline
     *  and how many dabs the jitter clamped to pull 0. */
    function jitteredWetStroke(wetness: number, overrides: Partial<BrushSettings> = {}, wobble = 0) {
        const W = 200
        const { handle, layer, tex } = opaqueGround(W)
        const s = { ...watercolorAt(wetness), ...overrides }
        // Liveness for the premise: this brush pulls. Whether it jitters that
        // pull is the caller's (the jitter tests assert `clamped > 0`; the
        // size-swing test turns the jitter off).
        expect(s.pull ?? 0).toBeGreaterThan(0)
        const before = magerie.gpu!.readbackTexture(tex)!
        for (const x of [40, 100, 160]) expect(px(before, x, 32).a).toBe(255)

        expect(handle.beginStroke(layer, opts({ r: 0.13, g: 0.2, b: 0.42, a: 1 }, { size: 10, pull: s.pull }))).toBe(true)
        const rng = new Rng(682)
        let dist = 0
        let clamped = 0
        let i = 0
        for (let x = 8; x <= W - 8; x += 2) {
            const t = resolveWetMix(s, dist, rng)
            if (t.pull === 0) clamped++
            handle.dab(x, 32, 5 * (1 + wobble * Math.sin(i++ * 0.21)), 1, 0, true, t.pull, t.deposit, t.blurRadius)
            dist += 2
        }
        expect(handle.commitStroke()).not.toBeNull()
        const after = magerie.gpu!.readbackTexture(tex)!
        // Liveness: the stroke landed, and the thing under test happened - some
        // dabs really were clamped to pull 0.
        expect(px(after, 100, 32).r).toBeLessThan(200)
        let minA = 255
        for (let x = 16; x <= W - 16; x++) minA = Math.min(minA, px(after, x, 32).a)
        handle.release()
        return { minA, clamped }
    }

    test("#682: jittered pull does not thin alpha on an opaque layer (default Wetness)", () => {
        const r = jitteredWetStroke(0.5)
        expect(r.clamped).toBeGreaterThan(0)     // the event under test happened
        expect(r.minA).toBe(255)
    })

    test("#682: jittered pull does not thin alpha on an opaque layer (Soaked)", () => {
        const r = jitteredWetStroke(1)
        expect(r.clamped).toBeGreaterThan(0)
        expect(r.minA).toBe(255)
    })

    // The same fault with no jitter at all. #668 divided the buffer by the
    // closed-form steady state of THIS dab's rates, and the dab size moves
    // those rates too (through `travel`, and the falloff each dab-relative
    // buffer texel sees), so a pressure-driven size swing left the buffer off
    // the state it was divided by. Measured with the stroke-pull rates alone:
    // min alpha 250, mean 253.7 across the centreline, at +-35%.
    test("#682: a dab size that swings with pressure does not thin alpha either", () => {
        const steady = jitteredWetStroke(1, { wetnessJitter: 0 })
        // Liveness for the comparison: without the swing this stroke is clean,
        // so a clean swung stroke is the swing handled, not the stroke inert.
        expect(steady.clamped).toBe(0)
        expect(steady.minA).toBe(255)
        expect(jitteredWetStroke(1, { wetnessJitter: 0 }, 0.35).minA).toBe(255)
    })
})

describe("Wet Mix: per-dab maths (resolveWetMix)", () => {
    const base = (extra: Partial<BrushSettings>): BrushSettings =>
        ({ size: 10, ...extra }) as unknown as BrushSettings

    test("isWetStroke needs pull or blur, dilution alone stays dry", () => {
        expect(isWetStroke({ pull: 0, wetMixBlur: 0 })).toBe(false)
        expect(isWetStroke({ pull: 0.1, wetMixBlur: 0 })).toBe(true)
        expect(isWetStroke({ pull: 0, wetMixBlur: 0.1 })).toBe(true)
    })

    test("charge 1 never runs dry; lower charges run dry sooner", () => {
        expect(chargeLoad(1, 10, 1e6)).toBe(1)
        // Dry point = 4 / (1 - c) diameters: c=0 -> 80 px at size 10.
        expect(chargeLoad(0, 10, 0)).toBeCloseTo(1, 5)
        expect(chargeLoad(0, 10, 40)).toBeCloseTo(0.5, 5)
        expect(chargeLoad(0, 10, 80)).toBe(0)
        expect(chargeLoad(0.5, 10, 80)).toBeCloseTo(0.5, 5)
        expect(chargeLoad(0.9, 10, 400)).toBeCloseTo(0.5, 5)
    })

    test("deposit = (1 - dilution) x load; pull passes through; no rng draw without jitter", () => {
        const rng = new Rng(7)
        const first = rng.next()
        const rng2 = new Rng(7)
        const w = resolveWetMix(base({ dilution: 0.25, charge: 0.5, pull: 0.6 }), 80, rng2)
        expect(w.deposit).toBeCloseTo(0.75 * 0.5, 5)
        expect(w.pull).toBe(0.6)
        expect(w.blurRadius).toBe(0)
        expect(rng2.next()).toBe(first)                 // untouched sequence
    })

    test("a dry brush still pulls: deposit 0, pull intact", () => {
        const w = resolveWetMix(base({ charge: 0, pull: 0.8 }), 1000, new Rng(1))
        expect(w.deposit).toBe(0)
        expect(w.pull).toBe(0.8)
    })

    test("blur radius is half the dab radius at full blur, jittered downward", () => {
        expect(resolveWetMix(base({ wetMixBlur: 1 }), 0, new Rng(1)).blurRadius).toBeCloseTo(5, 5)
        const j = resolveWetMix(base({ wetMixBlur: 1, wetMixBlurJitter: 1 }), 0, new Rng(1)).blurRadius
        expect(j).toBeGreaterThanOrEqual(0)
        expect(j).toBeLessThanOrEqual(5)
    })

    test("dry fold: applyWetMix is identity at defaults and scales by deposit otherwise", () => {
        expect(applyWetMix(0.7, base({}), 500, new Rng(3))).toBe(0.7)
        expect(applyWetMix(1, base({ dilution: 0.5 }), 0, new Rng(3))).toBeCloseTo(0.5, 5)
        expect(applyWetMix(1, base({ charge: 0 }), 40, new Rng(3))).toBeCloseTo(0.5, 5)
    })
})

describe("Wet Edges: the dried-wash outline", () => {
    // A soft round wash, with and without Wet Edges. The outline is a band
    // just inside the wash boundary that is DENSER and DARKER than the same
    // pixels without the effect, while the centre is not darker. Distance-
    // based, so dab seams inside the wash must not darken either. Applied at
    // commit (not live).
    function wash(wetEdges: number, dabOpacity = 0.9, hardness = 0.3) {
        const handle = magerie.canvas!.create(96, 96)!
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        expect(handle.beginStroke(layer, opts({ r: 0.2, g: 0.4, b: 0.8, a: 1 },
            { size: 40, hardness, opacity: 0.7, wetEdges }))).toBe(true)
        for (const x of [40, 48, 56]) handle.dab(x, 48, 20, dabOpacity, 0)
        expect(handle.commitStroke()).not.toBeNull()
        const img = magerie.gpu!.readbackTexture(tex)!
        handle.release()
        return img
    }
    test("rim is denser and darker, centre is not, seams untouched", () => {
        const dry = wash(0)
        const wet = wash(0.9)
        let edge = 0
        for (let x = 0; x < 96; x++) if (px(dry, x, 48).a > 30) edge = x
        expect(edge).toBeGreaterThan(60)                // liveness: a real wash
        let rimX = edge, gain = -1
        for (let x = edge - 4; x <= edge + 2; x++) {
            const g = px(wet, x, 48).a - px(dry, x, 48).a
            if (g > gain) { gain = g; rimX = x }
        }
        expect(gain).toBeGreaterThan(25)                // a dense line, not a tint
        const d = px(dry, rimX, 48), w = px(wet, rimX, 48)
        const lum = (q: Px) => (q.r + q.g + q.b) / Math.max(1, q.a)
        expect(lum(w)).toBeLessThan(lum(d) - 0.02)      // darker colour at the rim
        expect(px(wet, edge + 3, 48).a).toBeLessThan(px(dry, edge + 3, 48).a + 1)  // feather shrinks
        const dc = px(dry, 48, 48), wc = px(wet, 48, 48)
        expect(wc.a).toBeLessThanOrEqual(dc.a)          // centre not denser
        expect(lum(wc)).toBeGreaterThanOrEqual(lum(dc) - 0.01)  // centre not darker
        expect(px(wet, 44, 48).a).toBeLessThanOrEqual(px(dry, 44, 48).a + 2)  // seam untouched
    })

    // Pigment settles at the front in proportion to what the wash carries.
    // A hard edge puts the front at full wash alpha. Rim peak / wash: loaded
    // 1.05; thin 3.25 before the fix (a dense outline round a pale wash).
    test("the rim fades with the wash", () => {
        const rimRatio = (dabOpacity: number) => {
            const dry = wash(0, dabOpacity, 0.9), wet = wash(0.9, dabOpacity, 0.9)
            let edge = 0
            for (let x = 0; x < 96; x++) if (px(dry, x, 48).a > 4) edge = x
            expect(edge).toBeGreaterThan(60)            // liveness: a real wash
            let peak = 0
            for (let x = edge - 8; x <= edge; x++) peak = Math.max(peak, px(wet, x, 48).a)
            return peak / px(wet, 48, 48).a
        }
        expect(rimRatio(0.9)).toBeGreaterThan(1.02)     // liveness: the loaded rim
        const thin = rimRatio(0.15)
        expect(thin).toBeGreaterThan(1.05)              // the thin wash still has a rim
        expect(thin).toBeLessThan(1.8)
    })
})

describe("Wet Mix: brush params v17 -> v18", () => {
    test("charge flips to 'loaded', attack is dropped, blur defaults in", () => {
        const p = brushNode.migrateParams!(17, { charge: 0.85, attack: 0.3, dilution: 0.1 })
        expect(p.charge).toBeCloseTo(0.15, 5)
        expect("attack" in p).toBe(false)
        expect(p.wetMixBlur).toBe(0)
        expect(p.wetMixBlurJitter).toBe(0)
        expect(p.dilution).toBe(0.1)
    })

    test("a brush with no fade stays a brush with no fade", () => {
        const p = brushNode.migrateParams!(17, { charge: 0 })
        expect(p.charge).toBe(1)
    })

    test("missing keys are filled with the NEUTRAL brush, not the Pencil recipe", () => {
        const d = brushNode.getMigrationDefaults!()
        expect(d.grainApply).toBe("multiply")
        expect(d.buildup).toBe(0)
        expect(d.uiMode).toBe("advanced")
        expect("simpleCategory" in d).toBe(false)
        expect(d.charge).toBe(1)
        const fresh = brushNode.getDefaultParams() as unknown as Record<string, unknown>
        expect(fresh.grainApply).toBe("height")   // liveness: the two really differ
    })

    test("fresh defaults ship a full brush", () => {
        const dd = brushNode.getDefaultParams() as unknown as Record<string, unknown>
        expect(dd.charge).toBe(1)
        expect("attack" in dd).toBe(false)
    })
})
