// radiusFull renders a PILL (stadium), not an ellipse — cross-platform pin.
//
// CSS clamps an oversized border-radius to min(w,h)/2 per corner, giving a
// wide rect semicircular end caps (a stadium). Metal has done the same since
// #487. D2D1_ROUNDED_RECT, however, clamps radiusX/radiusY PER AXIS
// (radiusX -> w/2, radiusY -> h/2), so an unclamped 9999 radius on a wide
// rect used to render a full ELLIPSE on Windows — every `radiusFull` pill
// looked oval. D2DRenderer now clamps like Metal; this test pins the shape
// on both platforms by sampling a point that is inside the stadium but
// OUTSIDE the ellipse.
//
//   rect 120x24, radius clamped to 12:
//     P1 (x+20, y+1)  — inside stadium (past the 12px corner cap on the flat
//                       top edge), ~2px OUTSIDE the ellipse -> must be filled
//     P2 (x+2,  y+2)  — outside both (inside the corner cap's cut) -> bg
//     P3 (x+60, y+12) — dead center -> filled (liveness for the fill itself)

import React from "react"
import { describe, test, mountTestHarness, advanceFrames, getElement } from "./framework"
import { View } from "magerie-react"

const isRed = (p: { r: number; g: number; b: number } | null | undefined): boolean =>
    !!p && p.r > 180 && p.g < 100 && p.b < 100

function mountPill(borderWidth?: number) {
    mountTestHarness(
        <View testID="pill-root" style={{ flex: 1, backgroundColor: "#101010", padding: 40 }}>
            <View
                testID="pill"
                style={{
                    width: 120,
                    height: 24,
                    borderRadius: 9999,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colors, theme-independent
                    backgroundColor: "#ff0000",
                    ...(borderWidth
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colors, theme-independent
                        ? { borderWidth, borderColor: "#ff0000" }
                        : null),
                }}
            />
        </View>
    )
    advanceFrames(3)
    magerie.forceRender()
    const e = getElement("pill")
    if (!e) throw new Error("pill element not found")
    return e.getScreenRect()
}

describe("radiusFull renders a stadium, not an ellipse (#487 parity)", () => {
    test("filled pill: flat top edge past the corner cap is painted", () => {
        const r = mountPill()
        const center = magerie.readPixel(Math.round(r.x + 60), Math.round(r.y + 12))
        if (!isRed(center)) throw new Error(`liveness: pill center not filled (got ${JSON.stringify(center)})`)

        const flatEdge = magerie.readPixel(Math.round(r.x + 20), Math.round(r.y + 1))
        if (!isRed(flatEdge)) {
            throw new Error(
                `pill renders as an ELLIPSE: (x+20, y+1) is inside a stadium's flat top edge ` +
                `but unpainted (got ${JSON.stringify(flatEdge)}). D2D per-axis radius clamp ` +
                `regressed — see D2DRenderer ClampedCornerRadius.`
            )
        }

        const cornerCut = magerie.readPixel(Math.round(r.x + 2), Math.round(r.y + 2))
        if (isRed(cornerCut)) {
            throw new Error("corner cap cut is painted — radius not applied at all")
        }
    })

    test("stroked pill keeps the stadium outline", () => {
        const r = mountPill(2)
        const flatEdge = magerie.readPixel(Math.round(r.x + 20), Math.round(r.y + 1))
        if (!isRed(flatEdge)) {
            throw new Error(
                `stroked pill renders as an ELLIPSE at (x+20, y+1): got ${JSON.stringify(flatEdge)}`
            )
        }
    })
})
