// UI Belief Audit - framebuffer ink measurements
//
// Pixel-level verification of the text/icon issues reported against the
// ui-audit-gallery specimens (TB1, TB3, TB4, TB5, I5). Each test isolates one
// specimen with high-contrast colors, scans the framebuffer via
// magerie.readPixel, and pins glyph-ink extents against borders and boxes.
//
// Two kinds of assertions live here:
//   PIN            - the correct pattern, must keep holding.
//   CHARACTERIZE   - documented engine policy with sharp edges (#485: the
//                    cap-mass-centered trim-none box has zero slack below the
//                    descender, and borders are paint-only so they overlap
//                    that edge; #487: unclamped radiusFull draws nothing).
//                    If an engine change flips one of these, update the
//                    matching gallery caption + docs before "fixing" the test.
//
// The first revision mis-diagnosed #485 as a measure-vs-render mismatch and
// #486 as "trim none drops the segment bg". Measure and render agree (the box
// is capH + 2*symPad, symmetric around the cap centre); the bg drop was a
// Text.tsx style-array bug (fixed; pinned in TB5). capTrim + explicit
// lineHeight used to top-anchor; the engine now cap-centres it (TB4).
//
// Diagnostic output: lines prefixed INK-DIAG. To see them, bake this filter,
// then run the harness copy from the repo root:
//   ./test.sh --no-build --filter "ink audit"
//   build/Magerie-harness.app/Contents/MacOS/Magerie --test 2>&1 | grep "INK-DIAG"
//
// Measured @ fontSize 13 (SF Pro, macOS): capHeight 9.32, ascent 10.01,
// descent 2.99, trim-none leading ~3 split above/below the glyph run.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getElement,
    advanceFrames,
    auditLayout,
} from "./framework"
import { View, Text, BodyText } from "../src/magerie-react"
import { Icon, Button, Switch, Select, Slider, AppOverlayProvider, registerUiIcons } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { S2PanelCard } from "../src/examples/recipes/ui-audit-gallery-content"

registerUiIcons()

// Scan helpers. All coordinates are logical (getScreenRect space); readPixel
// samples the framebuffer at 1-logical-px resolution.

type Pred = (p: { r: number; g: number; b: number }) => boolean

const isBright: Pred = (p) => p.r + p.g + p.b > 400
const isDark: Pred = (p) => p.r + p.g + p.b < 200

/** Vertical ink extent: first and last row in [y0, y1] containing a matching
 *  pixel anywhere in [x0, x1]. Returns null if nothing matches. */
function inkRows(x0: number, x1: number, y0: number, y1: number, pred: Pred = isBright) {
    let top = -1
    let bottom = -1
    for (let y = Math.round(y0); y <= Math.round(y1); y++) {
        let hit = false
        for (let x = Math.round(x0); x <= Math.round(x1); x++) {
            const p = magerie.readPixel(x, y)
            if (p && pred(p)) { hit = true; break }
        }
        if (hit) {
            if (top < 0) top = y
            bottom = y
        }
    }
    return top >= 0 ? { top, bottom } : null
}

/** Horizontal ink extent over a row band. */
function inkCols(x0: number, x1: number, y0: number, y1: number, pred: Pred = isBright) {
    let left = -1
    let right = -1
    for (let x = Math.round(x0); x <= Math.round(x1); x++) {
        let hit = false
        for (let y = Math.round(y0); y <= Math.round(y1); y++) {
            const p = magerie.readPixel(x, y)
            if (p && pred(p)) { hit = true; break }
        }
        if (hit) {
            if (left < 0) left = x
            right = x
        }
    }
    return left >= 0 ? { left, right } : null
}

/** getElement that throws instead of returning undefined (keeps the tests
 *  type-drift ratchet clean; a missing element should fail loudly anyway). */
function el(id: string) {
    const e = getElement(id)
    if (!e) throw new Error(`ink audit: element not found: ${id}`)
    return e
}

function diag(label: string, data: Record<string, number | string>) {
    const parts = Object.entries(data).map(([k, v]) => `${k}=${typeof v === "number" ? Math.round(v * 100) / 100 : v}`)
    console.log(`INK-DIAG ${label} ${parts.join(" ")}`)
}

function mountInk(children: React.ReactNode) {
    mountTestHarness(
        <ThemeProvider theme={carbonTheme}>
            <View testID="ink-root" style={{ flex: 1, backgroundColor: "#101010", padding: 40, gap: 24, alignItems: "flex-start" }}>
                {children}
            </View>
        </ThemeProvider>
    )
    advanceFrames(3)
    magerie.forceRender()
}

const RED = "#ff0000"

// Some pins are consequences of the PLATFORM font's metric shape, not of the
// engine geometry itself. SF Pro's descent equals its symPad (zero bottom
// slack); Segoe UI's nominal descent exceeds its actual descender ink
// (~3px slack, Windows run 2026-07-22). The geometry formulas are pinned
// cross-platform; the slack distribution is pinned per platform.
const IS_MAC = magerie.platform === "macos"

describe("UI belief audit - ink audit", () => {
    test("TB1: trim-none box is cap-centered with ZERO slack below the descender (#485)", () => {
        mountInk(
            <View testID="tb1-body-box" style={{ borderWidth: 1, borderColor: RED, paddingHorizontal: 8, alignSelf: "flex-start" }}>
                <BodyText testID="tb1-body" style={{ fontSize: 13, color: "#ffffff" }}>Copy graph type</BodyText>
            </View>
        )
        const box = el("tb1-body-box").getScreenRect()
        const txt = el("tb1-body").getScreenRect()
        const ink = inkRows(txt.x, txt.x + txt.width, box.y - 6, box.y + box.height + 6)
        expect(ink).not.toBe(null)
        if (!ink) return
        const m = magerie.getFontMetrics({ fontSize: 13 })
        const symPad = Math.max(m.ascent - m.capHeight, m.descent)
        const expectedBox = m.capHeight + 2 * symPad
        diag("tb1-body", {
            boxH: box.height, textH: txt.height, expectedBox,
            inkTop: ink.top, inkBottom: ink.bottom,
            topGap: ink.top - box.y,
            bottomSlack: (box.y + box.height) - ink.bottom,
        })
        // CHARACTERIZE (#485), corrected mechanism: the trim-none box is
        // capH + 2*symPad, SYMMETRIC around the cap centre (so flex-centering
        // optically centres any font - deliberate #420 design). borderWidth
        // never insets children (paint-only), so a zero-padding bordered
        // wrapper paints its border band over whatever reaches the box edge.
        // Workaround stands: tight wrappers need >= 2px vertical padding.
        //
        // Slack distribution is a FONT consequence, pinned per platform:
        // SF Pro's descent == symPad, so the descender ends at the box's
        // last row (zero bottom slack, the ink-under-border symptom). Segoe
        // UI's nominal descent (5.08 @ fs13) exceeds its actual descender
        // ink, leaving ~3px slack on Windows (measured bottomSlack=3).
        expect(Math.abs(box.height - expectedBox)).toBeLessThanOrEqual(2)   // wrapper == box (border adds no layout)
        expect(ink.top - box.y).toBeGreaterThanOrEqual(2)                   // slack pooled on top (Mac 3, Win 6)
        if (IS_MAC) {
            expect((box.y + box.height) - ink.bottom).toBeLessThanOrEqual(1.5)  // zero bottom slack (SF Pro)
        } else {
            expect((box.y + box.height) - ink.bottom).toBeLessThanOrEqual(4.5)  // nominal-metric slack (Segoe UI)
        }
    })

    test("TB3: half-leading adds ~4px to the visual top padding of prose cards", () => {
        const LH = 13 * 1.5
        mountInk(
            <View testID="tb3-card" style={{ width: 260, padding: 12, borderWidth: 1, borderColor: RED, backgroundColor: "#101010" }}>
                <BodyText testID="tb3-text" style={{ fontSize: 13, lineHeight: LH, color: "#ffffff" }}>
                    Procedural filters re-run on every upstream change and stay fully editable.
                </BodyText>
            </View>
        )
        const card = el("tb3-card").getScreenRect()
        const txt = el("tb3-text").getScreenRect()
        const ink = inkRows(txt.x, txt.x + txt.width, card.y, card.y + card.height)
        const cols = inkCols(card.x, card.x + 60, txt.y, txt.y + LH)
        expect(ink).not.toBe(null)
        expect(cols).not.toBe(null)
        if (!ink || !cols) return
        const topGap = ink.top - (card.y + 1)
        const leftGap = cols.left - (card.x + 1)
        diag("tb3", { visualTopGap: topGap, visualLeftGap: leftGap, lineHeight: LH })
        // PIN the rule of thumb: first-line ink sits (lineHeight - fontSize)/2
        // + (ascent - capHeight) below the padding line, ~4px at 13/19.5. A
        // card that wants a VISUAL 12px top inset should use paddingTop 8.
        expect(leftGap).toBeGreaterThanOrEqual(11)
        expect(leftGap).toBeLessThanOrEqual(14)
        expect(topGap - leftGap).toBeGreaterThanOrEqual(2)
        expect(topGap - leftGap).toBeLessThanOrEqual(6)
    })

    test("TB4: explicit lineHeight cap-centers the glyphs in BOTH trim modes", () => {
        mountInk(
            <>
                <View testID="tb4-lh-box" style={{ borderWidth: 1, borderColor: RED, alignSelf: "flex-start" }}>
                    <Text testID="tb4-lh" style={{ fontSize: 13, lineHeight: 32, color: "#ffffff", paddingHorizontal: 8 }}>lineHeight 32</Text>
                </View>
                <View testID="tb4-lhnone-box" style={{ borderWidth: 1, borderColor: RED, alignSelf: "flex-start" }}>
                    <BodyText testID="tb4-lhnone" style={{ fontSize: 13, lineHeight: 32, color: "#ffffff", paddingHorizontal: 8 }}>lineHeight none</BodyText>
                </View>
                <View testID="tb4-center-box" style={{ borderWidth: 1, borderColor: RED, height: 32, justifyContent: "center", paddingHorizontal: 8, alignSelf: "flex-start" }}>
                    <Text testID="tb4-center" style={{ fontSize: 13, color: "#ffffff" }}>alignItems center</Text>
                </View>
            </>
        )
        const offsets: Record<string, number> = {}
        for (const kind of ["lh", "lhnone", "center"] as const) {
            const box = el(`tb4-${kind}-box`).getScreenRect()
            const ink = inkRows(box.x, box.x + box.width, box.y - 24, box.y + box.height + 24)
            expect(ink).not.toBe(null)
            if (!ink) return
            const offset = (ink.top + ink.bottom) / 2 - (box.y + box.height / 2)
            offsets[kind] = offset
            diag(`tb4-${kind}`, { boxH: box.height, inkTop: ink.top, inkBottom: ink.bottom, centerOffset: offset })
        }
        // PIN: all three centering routes agree. cap-trim + lineHeight used
        // to top-anchor the run (first ui-audit round measured -10.5px); the
        // engine now cap-centres whenever an explicit lineHeight grows the
        // box past capHeight (CoreTextEngine + DirectWriteEngine
        // CapLineOffsetFor / baselineTarget, ui-audit round 2).
        expect(Math.abs(offsets.lh)).toBeLessThanOrEqual(2)
        expect(Math.abs(offsets.lhnone)).toBeLessThanOrEqual(2)
        expect(Math.abs(offsets.center)).toBeLessThanOrEqual(2)
    })

    test("TB5: segment background - cap-trim pill hugs the cap box; trim-none pill contains the descender", () => {
        mountInk(
            <>
                <View style={{ backgroundColor: "#ffffff", padding: 12, alignSelf: "flex-start" }}>
                    <Text testID="tb5-cap" style={{
                        fontSize: 13, color: "#000000",
                        backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4,
                    }}>grain</Text>
                </View>
                <View style={{ backgroundColor: "#ffffff", padding: 12, alignSelf: "flex-start" }}>
                    <BodyText testID="tb5-none" style={{
                        fontSize: 13, color: "#000000",
                        backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4,
                    }}>grain</BodyText>
                </View>
                <View style={{ backgroundColor: "#ffffff", padding: 12, alignSelf: "flex-start" }}>
                    <BodyText testID="tb5-pady" style={{
                        fontSize: 13, color: "#000000",
                        backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4, backgroundPaddingY: 2,
                    }}>grain</BodyText>
                </View>
            </>
        )
        const isPill: Pred = (p) => p.b > 180 && p.r < 150

        // Cap-trim + Extent: the pill equals the layout box, which under
        // cap-trim is the CAP box - the descender of "g" pokes ~3px below it.
        // As-specced (the Extent model brackets the layout box); the pill
        // recipe for descender-bearing text is trim-none (below), or the
        // CapAlphabetic edge for deliberate cap-hugging chips.
        const capTxt = el("tb5-cap").getScreenRect()
        const capPill = inkRows(capTxt.x - 6, capTxt.x + capTxt.width + 6, capTxt.y - 10, capTxt.y + capTxt.height + 10, isPill)
        const capInk = inkRows(capTxt.x - 6, capTxt.x + capTxt.width + 6, capTxt.y - 10, capTxt.y + capTxt.height + 10, isDark)
        expect(capPill).not.toBe(null)
        expect(capInk).not.toBe(null)
        if (!capPill || !capInk) return
        diag("tb5-cap", { pillTop: capPill.top, pillBottom: capPill.bottom, inkBottom: capInk.bottom, descenderPastPill: capInk.bottom - capPill.bottom })
        expect(capInk.bottom - capPill.bottom).toBeGreaterThanOrEqual(2)

        // PIN (#486 fix): BodyText / array styles keep their segment bg
        // (Text.tsx used to read style props off the array and silently drop
        // the background), and the trim-none Extent pill CONTAINS the
        // descender: the trim-none layout box reserves descent, so the pill
        // brackets the full glyph run.
        const noneTxt = el("tb5-none").getScreenRect()
        const nonePill = inkRows(noneTxt.x - 6, noneTxt.x + noneTxt.width + 6, noneTxt.y - 10, noneTxt.y + noneTxt.height + 10, isPill)
        const noneInk = inkRows(noneTxt.x - 6, noneTxt.x + noneTxt.width + 6, noneTxt.y - 10, noneTxt.y + noneTxt.height + 10, isDark)
        expect(nonePill).not.toBe(null)
        expect(noneInk).not.toBe(null)
        if (!nonePill || !noneInk) return
        diag("tb5-none", {
            pillTop: nonePill.top, pillBottom: nonePill.bottom,
            inkTop: noneInk.top, inkBottom: noneInk.bottom,
            descenderPastPill: noneInk.bottom - nonePill.bottom,
        })
        expect(noneInk.bottom).toBeLessThanOrEqual(nonePill.bottom)
        expect(noneInk.top).toBeGreaterThanOrEqual(nonePill.top)

        // PIN: the standalone pill RECIPE adds backgroundPaddingY 2, which
        // inflates the pill ~2px per side beyond the bare trim-none pill and
        // gives the glyph ink comfortable clearance on both edges.
        // Scan band stays INSIDE the white card (padding 12): the dark page
        // background below the card would otherwise read as glyph ink.
        const padTxt = el("tb5-pady").getScreenRect()
        const padPill = inkRows(padTxt.x - 8, padTxt.x + padTxt.width + 8, padTxt.y - 8, padTxt.y + padTxt.height + 8, isPill)
        const padInk = inkRows(padTxt.x - 8, padTxt.x + padTxt.width + 8, padTxt.y - 8, padTxt.y + padTxt.height + 8, isDark)
        expect(padPill).not.toBe(null)
        expect(padInk).not.toBe(null)
        if (!padPill || !padInk) return
        diag("tb5-pady", {
            pillTop: padPill.top, pillBottom: padPill.bottom,
            inkTop: padInk.top, inkBottom: padInk.bottom,
            growth: (padPill.bottom - padPill.top) - (nonePill.bottom - nonePill.top),
        })
        const growth = (padPill.bottom - padPill.top) - (nonePill.bottom - nonePill.top)
        expect(growth).toBeGreaterThanOrEqual(3)
        expect(growth).toBeLessThanOrEqual(6)
        expect(padInk.top - padPill.top).toBeGreaterThanOrEqual(2)
        expect(padPill.bottom - padInk.bottom).toBeGreaterThanOrEqual(2)
    })

    test("E2: radiusFull clamps to min(w,h)/2 and paints the same pill as h/2 (#487)", () => {
        mountInk(
            <>
                <View testID="e2-full" style={{ width: 64, height: 40, borderRadius: 9999, backgroundColor: "#3fc7eb" }} />
                <View testID="e2-half" style={{ width: 64, height: 40, borderRadius: 20, backgroundColor: "#3fc7eb" }} />
            </>
        )
        const isFill: Pred = (p) => p.b > 180 && p.r < 150
        const full = el("e2-full").getScreenRect()
        const half = el("e2-half").getScreenRect()
        const fullInk = inkRows(full.x, full.x + full.width, full.y, full.y + full.height, isFill)
        const halfInk = inkRows(half.x, half.x + half.width, half.y, half.y + half.height, isFill)
        diag("e2", {
            full: fullInk ? `${fullInk.top}..${fullInk.bottom}` : "NOT-PAINTED",
            half: halfInk ? `${halfInk.top}..${halfInk.bottom}` : "NOT-PAINTED",
        })
        // PIN (#487 fixed): corner radii clamp to min(w,h)/2 at draw time on
        // BOTH renderers now. Metal's AddSDFRoundedRect used to pass the raw
        // radius to the SDF and drew NOTHING for radiusFull 9999, while D2D
        // clamped internally - a cross-platform divergence exposed by the
        // Windows ui-audit run. Both the raw token and the explicit h/2
        // radius must paint the same pill band.
        expect(halfInk).not.toBe(null)
        expect(fullInk).not.toBe(null)
        if (!fullInk || !halfInk) return
        const fullH = fullInk.bottom - fullInk.top
        const halfH = halfInk.bottom - halfInk.top
        expect(Math.abs(fullH - halfH)).toBeLessThanOrEqual(2)
    })

    test("TB1b: asymmetric padding (top 2 / bottom 4) optically balances a tight BodyText chip", () => {
        mountInk(
            <View testID="tb1b-chip" style={{ borderWidth: 1, borderColor: RED, paddingHorizontal: 8, paddingTop: 2, paddingBottom: 4, alignSelf: "flex-start" }}>
                <BodyText testID="tb1b-text" style={{ fontSize: 13, color: "#ffffff" }}>Copy graph type</BodyText>
            </View>
        )
        const box = el("tb1b-chip").getScreenRect()
        const txt = el("tb1b-text").getScreenRect()
        const ink = inkRows(txt.x, txt.x + txt.width, box.y - 6, box.y + box.height + 6)
        expect(ink).not.toBe(null)
        if (!ink) return
        const topGap = ink.top - box.y
        const bottomGap = (box.y + box.height) - ink.bottom
        diag("tb1b", { topGap, bottomGap, imbalance: topGap - bottomGap })
        // PIN: the trim-none box is top-heavy (~2.3px extra above the
        // ascenders on Mac, ~3px on Windows), so a tight bordered chip wants
        // paddingBottom = paddingTop + 2 to read optically balanced. With
        // 2/4 the visual gaps agree within 2px on both platforms, and the
        // bottom clearance satisfies the border-clearance rule.
        expect(Math.abs(topGap - bottomGap)).toBeLessThanOrEqual(2)
        expect(bottomGap).toBeGreaterThanOrEqual(3)
    })

    test("TB5c: cap-trim and trim-none text on one flex-centered row - measure the vertical drift", () => {
        mountInk(
            <View style={{ backgroundColor: "#ffffff", padding: 12, alignSelf: "flex-start" }}>
                <View testID="tb5c-row" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text testID="tb5c-cap" style={{ fontSize: 13, color: "#000000" }}>grain</Text>
                    <BodyText testID="tb5c-none" style={{ fontSize: 13, color: "#000000" }}>grain</BodyText>
                    <Text testID="tb5c-cap-bg" style={{ fontSize: 13, color: "#000000", backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4 }}>grain</Text>
                    <BodyText testID="tb5c-none-bg" style={{ fontSize: 13, color: "#000000", backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4 }}>grain</BodyText>
                </View>
            </View>
        )
        const inks: Record<string, { top: number; bottom: number }> = {}
        for (const id of ["tb5c-cap", "tb5c-none", "tb5c-cap-bg", "tb5c-none-bg"] as const) {
            const r = el(id).getScreenRect()
            const ink = inkRows(r.x, r.x + r.width, r.y - 8, r.y + r.height + 8, isDark)
            expect(ink).not.toBe(null)
            if (!ink) return
            inks[id] = ink
        }
        diag("tb5c", {
            capTop: inks["tb5c-cap"].top,
            noneTop: inks["tb5c-none"].top,
            capBgTop: inks["tb5c-cap-bg"].top,
            noneBgTop: inks["tb5c-none-bg"].top,
            plainDrift: inks["tb5c-none"].top - inks["tb5c-cap"].top,
            bgDrift: inks["tb5c-none-bg"].top - inks["tb5c-cap-bg"].top,
            capBgVsCap: inks["tb5c-cap-bg"].top - inks["tb5c-cap"].top,
            noneBgVsNone: inks["tb5c-none-bg"].top - inks["tb5c-none"].top,
        })
        const snap = magerie.snapshotElementTree() as { testIdIndex?: Record<string, { rect: { y: number; h: number } }> } | null
        const walkFind = (node: import("../src/frame-debugger/types").ElementSnapshot, id: string): import("../src/frame-debugger/types").ElementSnapshot | null => {
            if (node.testId === id) return node
            for (const c of node.children) { const f = walkFind(c, id); if (f) return f }
            return null
        }
        for (const id of ["tb5c-cap", "tb5c-none", "tb5c-cap-bg", "tb5c-none-bg"] as const) {
            const n = snap ? walkFind(snap as unknown as import("../src/frame-debugger/types").ElementSnapshot, id) : null
            if (n) diag(`tb5c-rect-${id}`, { y: Math.round(n.rect.y * 1000) / 1000, h: Math.round(n.rect.h * 1000) / 1000 })
        }
        // The cap-centered box model's core promise: identical strings in
        // different trim modes land on the same glyph rows when flex-centered
        // in one row - with or without a segment background. EXACT zero since
        // #489: segmented text renders through the same glyph-atlas raster as
        // plain text (per-run colors), so there is no second rasterizer left
        // to drift.
        expect(inks["tb5c-none"].top - inks["tb5c-cap"].top).toBe(0)
        expect(inks["tb5c-none-bg"].top - inks["tb5c-cap-bg"].top).toBe(0)
        expect(inks["tb5c-cap-bg"].top - inks["tb5c-cap"].top).toBe(0)
        expect(inks["tb5c-none-bg"].top - inks["tb5c-none"].top).toBe(0)
    })

    test("TB5d: atlas vs texture path - same-row glyph alignment at sub-pixel offsets", () => {
        const offsets = [0, 0.25, 0.5, 0.75]
        mountInk(
            <View style={{ backgroundColor: "#ffffff", padding: 12, alignSelf: "flex-start", gap: 8 }}>
                {offsets.map((o, i) => (
                    <View key={i} testID={`tb5d-row-${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: o }}>
                        <BodyText testID={`tb5d-plain-${i}`} style={{ fontSize: 13, color: "#000000" }}>grain</BodyText>
                        <BodyText testID={`tb5d-bg-${i}`} style={{
                            fontSize: 13, color: "#000000",
                            backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4,
                        }}>grain</BodyText>
                    </View>
                ))}
                {/* Full-block glyphs: knife-edge ink bounds, no AA ambiguity.
                    The plain block sits on its own cyan strip so BOTH blocks'
                    edges anti-alias against the same background - otherwise
                    the dark-ink threshold crosses one row apart on white vs
                    cyan and fakes a 1px geometric offset. */}
                <View testID="tb5d-blocks" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View style={{ backgroundColor: "#3fc7eb" }}>
                        <BodyText testID="tb5d-block-plain" style={{ fontSize: 13, color: "#000000" }}>██</BodyText>
                    </View>
                    {/* Backing strip here too: the ascent-band pill is shorter
                        than the block glyph's full-em ink, so without it the
                        bg block's top AA rows land on white while the plain
                        one's land on cyan - the dark threshold crosses one
                        row apart and fakes a geometric offset. */}
                    <View style={{ backgroundColor: "#3fc7eb" }}>
                        <BodyText testID="tb5d-block-bg" style={{
                            fontSize: 13, color: "#000000",
                            backgroundColor: "#3fc7eb", backgroundRadius: 4, backgroundPaddingX: 4,
                        }}>██</BodyText>
                    </View>
                </View>
            </View>
        )
        const deltas: number[] = []
        for (let i = 0; i < offsets.length; i++) {
            const plain = el(`tb5d-plain-${i}`).getScreenRect()
            const bg = el(`tb5d-bg-${i}`).getScreenRect()
            const plainInk = inkRows(plain.x, plain.x + plain.width, plain.y - 6, plain.y + plain.height + 6, isDark)
            const bgInk = inkRows(bg.x, bg.x + bg.width, bg.y - 6, bg.y + bg.height + 6, isDark)
            expect(plainInk).not.toBe(null)
            expect(bgInk).not.toBe(null)
            if (!plainInk || !bgInk) return
            deltas.push(bgInk.top - plainInk.top)
            diag(`tb5d-${i}`, { offset: offsets[i], plainTop: plainInk.top, bgTop: bgInk.top, delta: bgInk.top - plainInk.top })
        }
        const bp = el("tb5d-block-plain").getScreenRect()
        const bb = el("tb5d-block-bg").getScreenRect()
        const bpInk = inkRows(bp.x, bp.x + bp.width, bp.y - 6, bp.y + bp.height + 6, isDark)
        const bbInk = inkRows(bb.x, bb.x + bb.width, bb.y - 6, bb.y + bb.height + 6, isDark)
        expect(bpInk).not.toBe(null)
        expect(bbInk).not.toBe(null)
        if (!bpInk || !bbInk) return
        diag("tb5d-blocks", {
            plainTop: bpInk.top, plainBottom: bpInk.bottom,
            bgTop: bbInk.top, bgBottom: bbInk.bottom,
            topDelta: bbInk.top - bpInk.top, bottomDelta: bbInk.bottom - bpInk.bottom,
        })
        // PIN (geometry): full-block glyphs have knife-edge ink bounds, so
        // they expose any real coordinate offset between the atlas path
        // (plain text) and the texture path (segment-bg text). EXACT zero -
        // the two paths' quad math and raster anchoring agree (verified after
        // the capTrim cache-key fix; both compute the same world baseline).
        expect(bbInk.top - bpInk.top).toBe(0)
        expect(bbInk.bottom - bpInk.bottom).toBe(0)
        // PIN (letterforms, #489 fixed): segmented/pill text now renders
        // through the glyph atlas with per-run colors - one rasterizer for
        // all opaque single-line text - so letterform rows match EXACTLY at
        // every sub-pixel origin. (Pre-#489 the texture path's AA profile
        // read one detection row lower; if this regresses, some gate pushed
        // segment text back onto the texture path.)
        for (const d of deltas) expect(d).toBe(0)
    })

    test("border-clearance guard: flags text ink within 2px of a bordered ancestor's bottom border (#485)", () => {
        mountInk(
            <>
                <View testID="bc-violation" style={{ borderWidth: 1, borderColor: RED, paddingHorizontal: 8, alignSelf: "flex-start" }}>
                    <BodyText testID="bc-violation-text" style={{ fontSize: 13, color: "#ffffff" }}>Copy graph type</BodyText>
                </View>
                <View testID="bc-compliant" style={{ borderWidth: 1, borderColor: RED, paddingHorizontal: 8, paddingVertical: 4, alignSelf: "flex-start" }}>
                    <BodyText testID="bc-compliant-text" style={{ fontSize: 13, color: "#ffffff" }}>Copy graph type</BodyText>
                </View>
            </>
        )
        const hits = auditLayout("ink-root")
            .filter((i) => i.category === "border-clearance")
            .map((i) => i.testId)
        // The zero-padding wrapper is flagged; the 4px-padded twin is clean.
        expect(hits.includes("bc-violation-text")).toBe(true)
        expect(hits.includes("bc-compliant-text")).toBe(false)
    })

    test("B2: real Button heights and label centering (docs claimed ~17/~30/~35)", () => {
        mountInk(
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
                <Button label="Small" size="sm" onPress={() => {}} testID="bm-sm" />
                <Button label="Medium" size="md" onPress={() => {}} testID="bm-md" />
                <Button label="Large" size="lg" onPress={() => {}} testID="bm-lg" />
            </View>
        )
        for (const s of ["sm", "md", "lg"] as const) {
            const r = el(`bm-${s}`).getScreenRect()
            const ink = inkRows(r.x, r.x + r.width, r.y, r.y + r.height)
            expect(ink).not.toBe(null)
            if (!ink) return
            const inkCenter = (ink.top + ink.bottom) / 2
            const boxCenter = r.y + r.height / 2
            diag(`button-${s}`, { h: r.height, labelCenterOffset: inkCenter - boxCenter })
            // PIN: label ink optically centered in the button (cap-mass
            // centering means full-ink center sits slightly low when the
            // label has descenders; "Small"/"Medium"/"Large" have g's).
            expect(Math.abs(inkCenter - boxCenter)).toBeLessThanOrEqual(2.5)
        }
        // PIN the real heights (docs said "~17 / ~30 / ~35"; these are the
        // rendered truths for the gallery caption).
        expect(el("bm-sm").getScreenRect().height).toBeGreaterThanOrEqual(16)
        expect(el("bm-sm").getScreenRect().height).toBeLessThanOrEqual(20)
        expect(el("bm-md").getScreenRect().height).toBeGreaterThanOrEqual(26)
        expect(el("bm-md").getScreenRect().height).toBeLessThanOrEqual(31)
        expect(el("bm-lg").getScreenRect().height).toBeGreaterThanOrEqual(33)
        expect(el("bm-lg").getScreenRect().height).toBeLessThanOrEqual(38)
    })

    test("C2: mixed controls on one centered row - visual centers align", () => {
        function Row() {
            return (
                <AppOverlayProvider>
                    <View testID="cm-row" style={{ height: 32, flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text testID="cm-label" style={{ fontSize: 14, color: "#ffffff" }}>Blend</Text>
                        <View style={{ width: 120 }}>
                            <Select value="a" options={[{ label: "Multiply", value: "a" }]} onChange={() => {}} testID="cm-select" />
                        </View>
                        <View testID="cm-slider" style={{ width: 100 }}>
                            <Slider value={0.5} min={0} max={1} onChange={() => {}} />
                        </View>
                        <Switch value={true} onChange={() => {}} testID="cm-switch" />
                    </View>
                </AppOverlayProvider>
            )
        }
        mountInk(<Row />)
        const row = el("cm-row").getScreenRect()
        const rowCenter = row.y + row.height / 2
        const offsets: Record<string, number> = {}
        for (const id of ["cm-label", "cm-select-toggle", "cm-slider", "cm-switch"] as const) {
            const r = el(id).getScreenRect()
            offsets[id] = (r.y + r.height / 2) - rowCenter
        }
        diag("controlrow", {
            label: offsets["cm-label"], select: offsets["cm-select-toggle"],
            slider: offsets["cm-slider"], sw: offsets["cm-switch"],
        })
        // PIN: every control's box centers on the shared row axis within a
        // device pixel - mixed heights (26/24/22) and the cap-trim label all
        // share one visual centerline under alignItems center.
        for (const id of Object.keys(offsets)) {
            expect(Math.abs(offsets[id])).toBeLessThanOrEqual(1)
        }
    })

    test("S2: rendered group-gap truths - icon-tall rows absorb the descender, bare headers eat the gap", () => {
        mountInk(
            <>
                <S2PanelCard />
                {/* Bare cap-trim descender header (no icon): the case where
                    the cheat-sheet's "gap 8 reads ~5" actually applies. */}
                <View style={{ gap: 8, width: 200 }}>
                    <Text testID="s2-bare-h" style={{ fontSize: 14, color: "#ffffff" }}>Blend layers</Text>
                    <View testID="s2-bare-bar" style={{ height: 24, borderRadius: 4, backgroundColor: "#4a4a4a" }} />
                </View>
            </>
        )
        // Threshold must sit between surfaceHover #4a4a4a (sum 222) and the
        // textSecondary #aaaaaa label ink (sum 510): the h2 scan window's +8 rows
        // reach the bar below, and on Windows the boundary row reads as full
        // bar color (Mac AA keeps it under 220 by luck).
        const dim = (p: { r: number; g: number; b: number }) => p.r + p.g + p.b > 300
        const h1 = el("s2-h1").getScreenRect()
        const h2 = el("s2-h2").getScreenRect()
        const bar1a = el("s2-bar1a").getScreenRect()
        const bar1b = el("s2-bar1b").getScreenRect()
        const bar2a = el("s2-bar2a").getScreenRect()
        const bareH = el("s2-bare-h").getScreenRect()
        const bareBar = el("s2-bare-bar").getScreenRect()
        const h1Ink = inkRows(h1.x, h1.x + h1.width, h1.y - 6, h1.y + h1.height + 8)
        // SectionLabel renders textSecondary (#aaaaaa) - dim brightness pred.
        const h2Ink = inkRows(h2.x, h2.x + h2.width, h2.y - 6, h2.y + h2.height + 8, dim)
        const bareInk = inkRows(bareH.x, bareH.x + bareH.width, bareH.y - 6, bareH.y + bareH.height + 8)
        expect(h1Ink).not.toBe(null)
        expect(h2Ink).not.toBe(null)
        expect(bareInk).not.toBe(null)
        if (!h1Ink || !h2Ink || !bareInk) return
        const iconRowGap = bar1a.y - h1Ink.bottom             // 8, descender absorbed by the icon-tall row
        const barGap = bar1b.y - (bar1a.y + bar1a.height)     // pure box gap: 8 exact
        const groupGap = h2Ink.top - (bar1b.y + bar1b.height) // 20, cap-trim ink top == box top
        const upperGap = bar2a.y - h2Ink.bottom               // 8, uppercase: no descender
        const bareGap = bareBar.y - bareInk.bottom            // 8 layout, 'y' eats ~3 -> reads ~5
        diag("s2", { iconRowGap, barGap, groupGap, upperGap, bareGap })
        // PINS - the measured truths (which CORRECTED the initial belief):
        // an icon+label header row is TALLER than the text's cap box (icon
        // 14 >= cap ~10), so the centered text's internal bottom slack
        // absorbs the descender and the gap below reads TRUE. Only a BARE
        // cap-trim descender header eats its gap (~3px at 14px, the
        // cheat-sheet's "8 reads ~5"). Uppercase SectionLabel reads true
        // (no descenders - part of why it is the canonical group header).
        expect(barGap).toBeGreaterThanOrEqual(7.5)
        expect(barGap).toBeLessThanOrEqual(8.5)
        expect(iconRowGap).toBeGreaterThanOrEqual(6.5)
        expect(iconRowGap).toBeLessThanOrEqual(8.5)
        expect(upperGap).toBeGreaterThanOrEqual(6.5)
        expect(upperGap).toBeLessThanOrEqual(9)
        expect(groupGap).toBeGreaterThanOrEqual(18.5)
        expect(groupGap).toBeLessThanOrEqual(21.5)
        expect(bareGap).toBeGreaterThanOrEqual(3.5)
        expect(bareGap).toBeLessThanOrEqual(6.5)
    })

    test("I5: icon marginTop 3 optically centers a 14 icon on the first 19.5 line", () => {
        const LH = 13 * 1.5
        mountInk(
            <View testID="i5-row" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, width: 240 }}>
                <Icon testID="i5-icon" name="ui-zap" size={14} color="#ffffff" style={{ marginTop: 3 }} />
                <BodyText testID="i5-text" style={{ fontSize: 13, lineHeight: LH, color: "#ffffff", flex: 1 }}>
                    Baking discards live parameters and the upstream graph keeps running.
                </BodyText>
            </View>
        )
        const icon = el("i5-icon").getScreenRect()
        const txt = el("i5-text").getScreenRect()
        const iconInk = inkRows(icon.x, icon.x + icon.width, icon.y - 6, icon.y + icon.height + 6)
        const lineInk = inkRows(txt.x, txt.x + txt.width, txt.y - 2, txt.y + LH)
        expect(iconInk).not.toBe(null)
        expect(lineInk).not.toBe(null)
        if (!iconInk || !lineInk) return
        const delta = (iconInk.top + iconInk.bottom) / 2 - (lineInk.top + lineInk.bottom) / 2
        diag("i5", { iconInkTop: iconInk.top, iconInkBottom: iconInk.bottom, lineInkTop: lineInk.top, lineInkBottom: lineInk.bottom, iconVsLineCenter: delta })
        // PIN the corrected rule: marginTop = (lineHeight - iconSize) / 2,
        // rounded (3 at 19.5/14). The original gallery guess of 1 sat the icon
        // 3px high; user-reported, framebuffer-confirmed.
        expect(Math.abs(delta)).toBeLessThanOrEqual(1.5)
    })
})
