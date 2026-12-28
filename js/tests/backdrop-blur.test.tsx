// Cross-platform backdropBlur / backdropBlurFreeze regression tests.
//
// Renamed from translucency-regression.test (issue #193 Wave D #15) after
// the Windows D2D Gaussian blur shipped (#192) — these are now platform-
// agnostic baselines that catch regressions on either side.
//
// Four orthogonal checks:
//   1. backgroundColor + alpha 0.5 over a solid bg composites to a
//      mid-blend pixel (no-op on the blur path; pure compositor check).
//   2. backdropBlur softens an underlying high-frequency stripe pattern
//      so a gap-of-stripes sample lands at mid-luminance, not pure black.
//   3. backdropBlur reduces per-sample luminance variance across a
//      checkerboard background by >60% — a more rigorous version of (2)
//      that catches "blur radius silently ignored" regressions.
//   4. backdropBlurFreeze: true caches the backdrop on first frame and
//      doesn't update across subsequent ticks even when the underlying
//      pixels would change. Pinning this catches regressions to "freeze
//      flag silently ignored, blur recomputes every frame" (defeating
//      the optimization).
//
// Sample one pixel per assertion, tolerate ±48 for gamma / premul drift.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
} from "./framework"
import { View } from "magerie-react"

describe("backdropBlur", () => {
    test("backgroundColor with alpha 0.5 over solid bg produces mid-blend pixel", () => {
        // Black bg (0,0,0) + half-transparent white (255,255,255,0.5)
        // should composite to mid-grey ~ (128, 128, 128). Tolerance is
        // wide for gamma / premul roundtrip.
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                <View
                    style={{
                        position: "absolute",
                        left: 50, top: 50,
                        width: 100, height: 100,
                        backgroundColor: "rgba(255, 255, 255, 0.5)",
                    }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        // Sample dead-center of the inner translucent view.
        const px = magerie.readPixel(100, 100)
        expect(px).not.toBeNull()
        if (!px) return
        const lum = (px.r + px.g + px.b) / 3
        // ~128 is the perfect midpoint; allow ±48 for gamma / premul drift.
        expect(lum).toBeGreaterThan(80)
        expect(lum).toBeLessThan(180)
    })

    test("backdropBlur softens an underlying high-frequency pattern", () => {
        // Underlying content: a sharp black/white vertical stripe.
        // backdropBlur=20 should smear adjacent stripes together such
        // that a sampling point sees mid-luminance, not pure black or
        // pure white. Without backdrop blur (the current Windows
        // stub), the stripe stays sharp and the sample point lands on
        // either black or white — luminance ~0 or ~255 — which the
        // assertion rejects.
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                {/* Five 8-pixel-wide white stripes from x=40 to x=120,
                    8px gap between each — high-frequency content that
                    a Gaussian blur with radius 20 should average out. */}
                {[0, 1, 2, 3, 4].map(i => (
                    <View
                        key={i}
                        style={{
                            position: "absolute",
                            left: 40 + i * 16, top: 40,
                            width: 8, height: 120,
                            backgroundColor: "#ffffff",
                        }}
                    />
                ))}

                {/* The overlay applies backdropBlur — its own bg is
                    transparent so the only thing it adds is the blur
                    of what's behind. */}
                <View
                    style={{
                        position: "absolute",
                        left: 30, top: 30,
                        width: 140, height: 140,
                        backdropBlur: 20,
                    }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        // Stripes are at x = {40, 56, 72, 88, 104} each 8px wide.
        // Gaps between them are at x = {48..56, 64..72, 80..88, 96..104}.
        // Sample x=68 — mid of the gap between stripe-1 and stripe-2.
        // Without blur the pixel is pure black (lum=0); with backdrop
        // blur radius 20, the adjacent white stripes smear in and
        // luminance jumps well above zero.
        //
        // We also sample an "untouched" point at y=20 (above the
        // overlay's region at y=30..170) — confirms our setup actually
        // draws the stripes (no stripes visible there → lum 0).
        const gapPx = magerie.readPixel(68, 100)
        expect(gapPx).not.toBeNull()
        if (!gapPx) return
        const gapLum = (gapPx.r + gapPx.g + gapPx.b) / 3
        // Aliased (no blur) → ~0. Blurred → ~60-180 depending on kernel.
        // Threshold of 30 cleanly distinguishes.
        expect(gapLum).toBeGreaterThan(30)
    })

    test("backdropBlur radius 20 reduces luminance variance across a checkerboard", () => {
        // Underlying content: 5 white squares on a black bg arranged like a
        // checkerboard inside the blur overlay's region. Without blur, a
        // 5-pixel sample sweep across the region picks up alternating black
        // and white — variance is high (≥ 0.3 * 255^2). With a Gaussian
        // radius=20, all 5 sample points converge near the regional mean —
        // variance falls by more than 60%.
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                {[0, 1, 2, 3].map(i => (
                    <View
                        key={i}
                        style={{
                            position: "absolute",
                            left: 40 + (i % 2) * 60,
                            top: 40 + Math.floor(i / 2) * 60,
                            width: 40, height: 40,
                            backgroundColor: "#ffffff",
                        }}
                    />
                ))}
                <View
                    style={{
                        position: "absolute",
                        left: 30, top: 30,
                        width: 140, height: 140,
                        backdropBlur: 20,
                    }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        const samples = [
            { x: 60, y: 60 },   // inside white square 0
            { x: 130, y: 60 },  // inside white square 1
            { x: 60, y: 130 },  // inside white square 2
            { x: 130, y: 130 }, // inside white square 3
            { x: 100, y: 100 }, // dead-center gap
        ]
        const lums: number[] = []
        for (const s of samples) {
            const px = magerie.readPixel(s.x, s.y)
            expect(px).not.toBeNull()
            if (!px) return
            lums.push((px.r + px.g + px.b) / 3)
        }
        const mean = lums.reduce((a, b) => a + b, 0) / lums.length
        const variance = lums.reduce((a, l) => a + (l - mean) ** 2, 0) / lums.length

        // Unblurred this layout produces black/white extremes → variance
        // approaches max (~ (255/2)^2 = 16256). Blurred → all 5 samples
        // converge toward the regional mean → variance collapses. The
        // 7000 threshold cleanly separates "blur applied" (~5000) from
        // "blur silently ignored" (10000+).
        expect(variance).toBeLessThan(7000)
    })

    test("backdropBlurFreeze caches the blur across underlying changes", () => {
        // Goal: confirm that with `backdropBlurFreeze: true`, mutating the
        // underlying pixels after the first frame doesn't propagate into
        // the cached frosted-glass overlay. Without the freeze (audit-10
        // baseline), the blur recomputes every frame and the sampled pixel
        // tracks the change.
        //
        // The component drives its own state change via a setTimeout so
        // the freeze cache is preserved across the prop update — using
        // mountTestHarness twice would unmount + remount and discard
        // the cache.
        function MovingUnderneath() {
            const [x, setX] = React.useState(50)
            React.useEffect(() => {
                const id = setTimeout(() => setX(150), 50)
                return () => clearTimeout(id)
            }, [])
            return (
                <View
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: 200, height: 200,
                        backgroundColor: "#000000",
                    }}
                >
                    <View
                        style={{
                            position: "absolute",
                            left: x, top: 50,
                            width: 40, height: 100,
                            backgroundColor: "#ffffff",
                        }}
                    />
                    <View
                        style={{
                            position: "absolute",
                            left: 30, top: 30,
                            width: 140, height: 140,
                            backdropBlur: 20,
                            backdropBlurFreeze: true,
                        }}
                    />
                </View>
            )
        }

        mountTestHarness(<MovingUnderneath />)
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()
        const firstPx = magerie.readPixel(70, 100)
        expect(firstPx).not.toBeNull()
        if (!firstPx) return
        const firstLum = (firstPx.r + firstPx.g + firstPx.b) / 3

        // Drive the underlying box to a new position. The cached blur
        // (frozen on the first frame) should NOT pick this up.
        magerie.advanceTime(50)
        advanceFrames(4)
        magerie.flushLayout()
        magerie.forceRender()
        const cachedPx = magerie.readPixel(70, 100)
        expect(cachedPx).not.toBeNull()
        if (!cachedPx) return
        const cachedLum = (cachedPx.r + cachedPx.g + cachedPx.b) / 3

        // Cached blur should still see the white box near x=50 → sample lum
        // stays close to first frame. Without freeze, the white box moved
        // ~100px away and the sample falls toward 0. Tolerance ±30 absorbs
        // gamma roundtrip; cache divergence under regression is much larger.
        expect(Math.abs(cachedLum - firstLum)).toBeLessThan(30)
    })

    // #482 — the blurred backdrop must respect the element's group
    // opacity. On Windows the backdrop composite runs before the opacity
    // PushLayer; ungated, a transport bar hidden via opacity: 0 left its
    // blur ghosting over the video permanently. Metal is the spec: the
    // backdrop is drawn inside the compositing layer, so group opacity
    // modulates it like everything else.
    test("group opacity 0 removes the backdrop blur entirely", () => {
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                {[0, 1, 2, 3, 4].map(i => (
                    <View
                        key={i}
                        style={{
                            position: "absolute",
                            left: 40 + i * 16, top: 40,
                            width: 8, height: 120,
                            backgroundColor: "#ffffff",
                        }}
                    />
                ))}
                <View
                    style={{
                        position: "absolute",
                        left: 30, top: 30,
                        width: 140, height: 140,
                        backdropBlur: 20,
                        opacity: 0,
                    }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        // Gap between stripes must stay pure black — a ghosted blur
        // smears the adjacent white stripes in and lifts it well above 0.
        const gapPx = magerie.readPixel(68, 100)
        expect(gapPx).not.toBeNull()
        if (!gapPx) return
        expect((gapPx.r + gapPx.g + gapPx.b) / 3).toBeLessThan(10)

        // Mid-stripe must stay pure white — the sharp edge survives.
        const stripePx = magerie.readPixel(60, 100)
        expect(stripePx).not.toBeNull()
        if (!stripePx) return
        expect((stripePx.r + stripePx.g + stripePx.b) / 3).toBeGreaterThan(245)
    })

    test("backdrop blur strength tracks group opacity monotonically", () => {
        // Same stripe layout mounted three times at opacity 0 / 0.5 / 1.
        // The gap sample must rise monotonically: no blur → half-strength
        // blend → full blur. Relative assertions (not absolute bands)
        // keep this robust across the two platforms' blur kernels.
        const gapLumAtOpacity = (opacity: number): number => {
            mountTestHarness(
                <View
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: 200, height: 200,
                        backgroundColor: "#000000",
                    }}
                >
                    {[0, 1, 2, 3, 4].map(i => (
                        <View
                            key={i}
                            style={{
                                position: "absolute",
                                left: 40 + i * 16, top: 40,
                                width: 8, height: 120,
                                backgroundColor: "#ffffff",
                            }}
                        />
                    ))}
                    <View
                        style={{
                            position: "absolute",
                            left: 30, top: 30,
                            width: 140, height: 140,
                            backdropBlur: 20,
                            opacity,
                        }}
                    />
                </View>
            )
            advanceFrames(2)
            magerie.flushLayout()
            magerie.forceRender()
            const px = magerie.readPixel(68, 100)
            expect(px).not.toBeNull()
            if (!px) return 0
            return (px.r + px.g + px.b) / 3
        }

        const lumHidden = gapLumAtOpacity(0)
        const lumHalf = gapLumAtOpacity(0.5)
        const lumFull = gapLumAtOpacity(1)

        expect(lumHidden).toBeLessThan(10)
        // Existing blur tests guarantee the full-strength gap lum > 30,
        // so half-strength sits at least ~15 above hidden and ~15 below
        // full. Margin 10 absorbs gamma / premul drift.
        expect(lumHalf).toBeGreaterThan(lumHidden + 10)
        expect(lumFull).toBeGreaterThan(lumHalf + 10)
    })

    test("backdrop blur inside a fully faded ancestor stays invisible", () => {
        // The overlay itself is at opacity 1; its PARENT group fades to 0.
        // The parent takes the compositing-layer path (opacity < 1 with a
        // child), so the child's backdrop draw must land inside the
        // parent's layer — not on the target underneath it.
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                {[0, 1, 2, 3, 4].map(i => (
                    <View
                        key={i}
                        style={{
                            position: "absolute",
                            left: 40 + i * 16, top: 40,
                            width: 8, height: 120,
                            backgroundColor: "#ffffff",
                        }}
                    />
                ))}
                <View
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: 200, height: 200,
                        opacity: 0,
                    }}
                >
                    <View
                        style={{
                            position: "absolute",
                            left: 30, top: 30,
                            width: 140, height: 140,
                            backdropBlur: 20,
                        }}
                    />
                </View>
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        const gapPx = magerie.readPixel(68, 100)
        expect(gapPx).not.toBeNull()
        if (!gapPx) return
        expect((gapPx.r + gapPx.g + gapPx.b) / 3).toBeLessThan(10)

        const stripePx = magerie.readPixel(60, 100)
        expect(stripePx).not.toBeNull()
        if (!stripePx) return
        expect((stripePx.r + stripePx.g + stripePx.b) / 3).toBeGreaterThan(245)
    })

    test("backdrop blur inside a half-faded ancestor shows none of an earlier layer's pixels", () => {
        // The faded parent's layer comes from the pool, holding what the
        // magenta layer drew; the child reads its backdrop from that layer
        // before anything has been drawn into it. Everything here is grey,
        // so any colour in the pill is the earlier layer's.
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 400, height: 200, backgroundColor: "#404040" }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200, opacity: 0.99 }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200, backgroundColor: "#ff00ff" }} />
                </View>
                <View style={{ position: "absolute", left: 230, top: 30, width: 140, height: 140, opacity: 0.5 }}>
                    <View
                        style={{
                            position: "absolute",
                            left: 0, top: 0,
                            width: 140, height: 140,
                            backdropBlur: 20,
                            backgroundColor: "rgba(255, 255, 255, 0.1)",
                        }}
                    />
                </View>
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        // The magenta layer drew: the pool held its colour.
        const poison = magerie.readPixel(100, 100)
        expect(poison).not.toBeNull()
        if (!poison) return
        expect(`magenta layer ${poison.r - poison.g > 100 ? "drawn" : "missing"}`).toBe("magenta layer drawn")

        let worst = 0
        let at = ""
        for (let y = 40; y < 170; y += 10) {
            for (let x = 240; x < 370; x += 10) {
                const p = magerie.readPixel(x, y)
                if (!p) continue
                const chroma = Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b)
                if (chroma > worst) { worst = chroma; at = `(${x}, ${y}) = ${p.r},${p.g},${p.b}` }
            }
        }
        expect(`worst chroma in the pill: ${worst <= 6 ? "grey" : `${worst} at ${at}`}`).toBe("worst chroma in the pill: grey")
    })

    // #218 — BoxElement destructor must invalidate the renderer's
    // frozen-backdrop cache, otherwise:
    //   (a) sessions leak ~MB per popover / modal / scroll-recycled view
    //   (b) a freed BoxElement* whose address gets reused at the same
    //       screen position collides on the prior element's blurred bitmap
    test("frozen-backdrop cache invalidates on BoxElement unmount", () => {
        // Drain any prior test's frozen-backdrop entries via a fresh harness.
        // The detach-driven invalidate (this test's hypothesis) runs as part of
        // unmount, so this gives us a baseline that excludes other suites'
        // contributions.
        mountTestHarness(<View />)
        const baseline = magerie.getFrozenBackdropCacheSize()

        function Frozen() {
            return (
                <View
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: 200, height: 200,
                        backgroundColor: "#000000",
                    }}
                >
                    <View
                        style={{
                            position: "absolute",
                            left: 30, top: 30,
                            width: 140, height: 140,
                            backdropBlur: 20,
                            backdropBlurFreeze: true,
                        }}
                    />
                </View>
            )
        }

        // Mount with freeze → forceRender populates the cache.
        mountTestHarness(<Frozen />)
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()
        const afterMount = magerie.getFrozenBackdropCacheSize()
        expect(afterMount).toBeGreaterThan(baseline)

        // Replace the tree → React calls Element::RemoveChild on the frozen
        // BoxElement, which fires BoxElement::OnDetach → InvalidateFrozenBackdrop.
        // Cache must drop back to baseline immediately (no JS GC needed; the
        // ElementBindings map keeps the shared_ptr alive until shutdown).
        mountTestHarness(<View />)
        expect(magerie.getFrozenBackdropCacheSize()).toBe(baseline)

        // Remounting at the same position rebuilds a fresh cache entry —
        // the new BoxElement has its own pointer key.
        mountTestHarness(<Frozen />)
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()
        expect(magerie.getFrozenBackdropCacheSize()).toBeGreaterThan(baseline)
    })
})
