// Icon anti-aliasing regression test.
//
// Pins the visual quality of `IRenderer::DrawTrianglesWithAlpha`. The
// tessellator (PathTessellator.cpp) emits a 1-pixel "fringe" of alpha=0
// vertices around the silhouette, and rasterization interpolates that alpha
// into smooth edges. Alone, the fringe is only ~0.5 logical pixels wide:
// enough to exist, marginal for filled silhouettes at small icon sizes.
//
// On top of the fringe, the Mac renderer supersamples the mesh draw; the
// Windows one does not:
//   * macOS Metal renders into an MSAA texture (`_actualSampleCount` =
//     8/4/2 depending on device), resolved at EndFrame.
//   * Windows D3D11 batches mesh draws and renders them single-sample into
//     an offscreen texture (`FlushMeshBatch` → `EnsureMeshOffscreenResources`)
//     → D2D DrawBitmap onto the current target. No MSAA there: it was not
//     bit-stable (docs/windows-notes.md "Mesh AA: why single-sample"), so the
//     Windows edge is the fringe alone.
//
// Together that is a multi-pixel coverage gradient along any diagonal edge.
// Aliased rendering (the old D2D FillMesh fallback) gives 0
// intermediate-luminance pixels along an edge sweep; this asserts ≥10 across
// a multi-row scan, which catches that and stays robust to the
// integer-logical sampling stride on a 2× DPI display (the comment at the
// assertion says why the threshold is not tighter).
//
// White icon on black: AA edges read grey, the bg (rgba 0,0,0) and the icon
// colour (rgba 255,255,255) blended by the rasterizer's coverage.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    getRect,
} from "./framework"
import { View } from "magerie-react"
import { Icon, registerIcon } from "../src/components/Icon"

// Diamond: every edge is diagonal, so a working AA pipeline MUST emit
// mid-coverage pixels somewhere along each edge.
// `fill="currentColor"` is required for IconElement to honour the `color`
// prop (IconElement.cpp:162, `fillIsCurrentColor ? _color : iconPath.fill`).
// Real icon bundles (js/src/components/Icon/bundles/) all use this pattern.
const DIAMOND_SVG =
    '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2 L22 12 L12 22 L2 12 Z"/></svg>'

describe("Icon edge anti-aliasing", () => {
    test("icon renders something visible at its layout rect (sanity)", () => {
        registerIcon("aa-diamond", DIAMOND_SVG)
        mountTestHarness(
            <View
                testID="bg"
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                <Icon
                    testID="aa-icon"
                    name="aa-diamond"
                    size={96}
                    color="#ffffff"
                    style={{ position: "absolute", left: 20, top: 20 }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        // Icon is at (20, 20) size 96 with a diamond (4 corners @ 50% of
        // each side of a 24-unit viewBox). The diamond's center is the
        // icon's rect center (68, 68). Corners of the icon RECT, e.g.
        // (180, 180), are OUTSIDE the diamond, so they show the View bg.
        const bgPx = magerie.readPixel(180, 180)
        expect(bgPx).not.toBeNull()
        if (!bgPx) return
        const bgLum = (bgPx.r + bgPx.g + bgPx.b) / 3
        expect(bgLum).toBeLessThan(40)

        // Diamond center — filled (currentColor → white) — expect bright.
        const iconCenterPx = magerie.readPixel(68, 68)
        expect(iconCenterPx).not.toBeNull()
        if (!iconCenterPx) return
        const iconCenterLum = (iconCenterPx.r + iconCenterPx.g + iconCenterPx.b) / 3
        expect(iconCenterLum).toBeGreaterThan(200)
    })

    test("diagonal edge has intermediate-luminance pixels (AA enabled)", () => {
        registerIcon("aa-diamond-2", DIAMOND_SVG)
        mountTestHarness(
            <View
                style={{
                    position: "absolute",
                    left: 0, top: 0,
                    width: 200, height: 200,
                    backgroundColor: "#000000",
                }}
            >
                <Icon
                    testID="aa-icon-2"
                    name="aa-diamond-2"
                    size={96}
                    color="#ffffff"
                    style={{ position: "absolute", left: 20, top: 20 }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        // Diamond geometry (icon at (20, 20), size 96, viewBox 24, scale 4×):
        //   - top vertex: (68, 28)
        //   - left vertex: (28, 68)
        //   - right vertex: (108, 68)
        //   - bottom vertex: (68, 108)
        // Upper-left edge equation: x + y = 96 (i.e., the path passes
        // through (28, 68), (48, 48), (68, 28)). We scan every row
        // from y=40 to y=60 and tally pixels whose luminance sits
        // strictly between fully-black and fully-white — those can
        // ONLY come from the AA pipeline.
        let intermediateCount = 0
        let solidWhiteCount = 0
        let solidBlackCount = 0
        for (let y = 40; y <= 60; y++) {
            const cross = 96 - y
            for (let x = cross - 15; x <= cross + 15; x++) {
                const px = magerie.readPixel(x, y)
                if (!px) continue
                const lum = (px.r + px.g + px.b) / 3
                if (lum > 240) solidWhiteCount++
                else if (lum < 16) solidBlackCount++
                else intermediateCount++
            }
        }

        // Aliased rendering gives ~0 intermediate-luminance pixels (every
        // sample pure black or pure white), as the first ID2D1Mesh + FillMesh
        // path on Windows did. An AA pipeline gives at least 1 intermediate
        // per row, so well over 10 across 21 rows. Not tighter on purpose: at
        // integer-logical sampling on a 2× display the AA gradient on a 45°
        // edge lands at a fixed lattice offset per row, so the count
        // saturates near 1×21 whether the AA source is fringe-only or MSAA.
        // Fringe-only vs MSAA is compared by pixel histogram instead
        // (docs/windows-notes.md "Mesh AA: why single-sample"); the old ~5x
        // gap for filled icons was measured before the fill fringe faced
        // outward on both windings.
        expect(intermediateCount).toBeGreaterThanOrEqual(10)
        // Sanity: each row must cross from outside to inside, i.e. the
        // scan sees BOTH some black AND some white. If either is 0 our
        // coordinate model is wrong, not the AA pipeline.
        expect(solidBlackCount).toBeGreaterThan(0)
        expect(solidWhiteCount).toBeGreaterThan(0)
    })
})
