// A glow's falloff and reach are the same on both platforms (#601). Metal's
// glow is a distance field, alpha = color.a * (1 - smoothstep(0, radius, d))
// at distance d outside the shape, and it is the spec; D2D stacked six
// rounded rects capped at 10pt, each at 0.2 alpha, ~3.5x dimmer and 4pt
// shorter. Glow is every node's selection highlight, so the gap showed on
// every selected node on Windows. rotated-shadow.test.tsx pins the glow's
// direction; this pins its magnitude, against the formula, not a table.

import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness } from "./framework"

const C = 200
const HALF = 60
const RADIUS = 15

const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
}

function mountGlowBar() {
    magerie.setWindowSize?.(400, 400)
    // 120x40 white bar centred at (200, 200), a red glow on black.
    mountTestHarness(
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colours, theme-independent
        <View style={{ flex: 1, backgroundColor: "#000000" }}>
            <View style={{
                position: "absolute", left: C - HALF, top: C - 20, width: 2 * HALF, height: 40,
                // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colours, theme-independent
                backgroundColor: "#ffffff", glow: { radius: RADIUS, color: "#ff0000" },
            }} />
        </View>
    )
    magerie.forceRender()
}

describe("a glow fades and reaches as far on both platforms (#601)", () => {
    test("red along the screen axis follows 1 - smoothstep(0, radius, d) past the edge", () => {
        mountGlowBar()
        // readPixel(x) reads the device pixel at the point's top-left; its
        // centre is half a device pixel further out.
        const half = 0.5 / magerie.getDevicePixelRatio()
        const rows: string[] = []
        let worst = 0
        for (const d of [2, 3, 4, 6, 8, 10, 12]) {
            const p = magerie.readPixel(C + HALF + d, C)
            const got = p ? p.r : -1
            const want = Math.round(255 * (1 - smoothstep(0, RADIUS, d + half)))
            worst = Math.max(worst, Math.abs(got - want))
            rows.push(`d=${d} got ${got} want ${want}`)
        }
        expect(`${rows.join(", ")}: worst ${worst} <= 15: ${worst <= 15}`).toBe(`${rows.join(", ")}: worst ${worst} <= 15: true`)
    })

    test("nothing past the glow's radius, and the bar itself is untouched", () => {
        mountGlowBar()
        const beyond = magerie.readPixel(C + HALF + RADIUS + 2, C)
        const body = magerie.readPixel(C, C)
        expect(`beyond ${JSON.stringify(beyond)}: ${!!beyond && beyond.r <= 6}`).toBe(`beyond ${JSON.stringify(beyond)}: true`)
        expect(`body ${JSON.stringify(body)}: ${!!body && body.r > 240 && body.g > 240 && body.b > 240}`).toBe(`body ${JSON.stringify(body)}: true`)
    })
})
