// Mixed corner radii, per corner. D2D lacked the CornerRadii overloads, so
// IRenderer's default drew every corner at the largest radius (now pure).
// Boxes: TL 30, BR 16, TR/BL square. Centre painted (liveness), TR/BL corners
// painted, TL/BR corners show the backdrop.

import React from "react"
import { describe, test, mountTestHarness, advanceFrames, getElement } from "./framework"
import { View } from "magerie-react"

type BoxStyle = { backgroundColor?: string; backgroundGradient?: string; borderWidth?: number; borderColor?: string }

const W = 120
const H = 80

type Px = { r: number; g: number; b: number } | null | undefined
const isRed = (p: Px): boolean => !!p && p.r > 180 && p.g < 100 && p.b < 100
const isBackdrop = (p: Px): boolean => !!p && p.r < 40 && p.g < 40 && p.b < 40

function mountBox(style: BoxStyle) {
    mountTestHarness(
        <View testID="corner-root" style={{ flex: 1, backgroundColor: "#101010", padding: 40 }}>
            <View
                testID="corner-box"
                style={{
                    width: W,
                    height: H,
                    borderTopLeftRadius: 30,
                    borderTopRightRadius: 0,
                    borderBottomRightRadius: 16,
                    borderBottomLeftRadius: 0,
                    ...style,
                }}
            />
        </View>
    )
    advanceFrames(3)
    magerie.forceRender()
    const e = getElement("corner-box")
    if (!e) throw new Error("corner-box element not found")
    return e.getScreenRect()
}

function corners(style: BoxStyle, what: string) {
    const r = mountBox(style)
    const at = (dx: number, dy: number) => magerie.readPixel(Math.round(r.x + dx), Math.round(r.y + dy))
    return { r, at, what }
}

function expectCorners(c: ReturnType<typeof corners>, centreCheck: boolean) {
    const { at, what } = c
    const report = (name: string, p: Px) => `${what}: ${name} got ${JSON.stringify(p)}`
    if (centreCheck) {
        const centre = at(W / 2, H / 2)
        if (!isRed(centre)) throw new Error(`liveness: ${report("centre not painted", centre)}`)
    }
    const topRight = at(W - 2, 1)
    if (!isRed(topRight)) throw new Error(report("square top-right corner is cut", topRight))
    const bottomLeft = at(1, H - 2)
    if (!isRed(bottomLeft)) throw new Error(report("square bottom-left corner is cut", bottomLeft))
    const topLeft = at(3, 3)
    if (!isBackdrop(topLeft)) throw new Error(report("30 px top-left corner is not cut", topLeft))
    const bottomRight = at(W - 3, H - 3)
    if (!isBackdrop(bottomRight)) throw new Error(report("16 px bottom-right corner is not cut", bottomRight))
}

describe("per-corner border radii draw per corner", () => {
    test("solid fill", () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colors, theme-independent
        expectCorners(corners({ backgroundColor: "#ff0000" }, "fill"), true)
    })

    test("linear gradient fill", () => {
        expectCorners(corners({ backgroundGradient: "linear-gradient(90deg, #ff0000, #ff0000)" }, "gradient"), true)
    })

    test("border only", () => {
        // A 4 px border on a transparent box: the corner samples sit in the band.
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colors, theme-independent
        expectCorners(corners({ borderWidth: 4, borderColor: "#ff0000" }, "border"), false)
    })
})
