// An Image's tintColor and luminanceAsAlpha reach the pixels on both
// platforms (#986). Metal's textured shader is the spec: with
// luminanceAsAlpha the texture's red channel is the alpha and the tint is the
// colour (the brush picker's mask thumbnails: a white silhouette over the
// chip); otherwise the texture is multiplied by the tint. D2D drew the bitmap
// as stored, so mask thumbnails showed as black squares on Windows.

import { View, Image } from "magerie-react"
import { describe, test, mountTestHarness, advanceFrames, readRegion, expectPixel } from "./framework"

const WIDTH = 160
const HEIGHT = 40
// The read's columns 15% and 85% across: flat black and flat white texels
// (linear filtering only mixes them near the seam), on the middle row.
const DARK_X = Math.round(WIDTH * 0.15)
const LIGHT_X = Math.round(WIDTH * 0.85)
const ROW = HEIGHT / 2
const TOLERANCE = 6

function gpu() {
    if (!magerie.gpu) throw new Error("this run has no GPU")
    return magerie.gpu
}

// A 4x1 texture: two opaque black texels, then two opaque white ones.
function blackWhiteTexture(): string {
    const bytes = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255])
    return gpu().createTextureFromRGBA(bytes, 4, 1)
}

function renderImage(ground: string, style: { luminanceAsAlpha?: boolean; tintColor?: string }) {
    const tex = blackWhiteTexture()
    try {
        mountTestHarness(
            <View style={{ flex: 1, padding: 40, backgroundColor: ground }}>
                <Image testID="tint-image" textureId={tex} style={{ width: WIDTH, height: HEIGHT, ...style }} />
            </View>
        )
        advanceFrames(3)
        return readRegion("tint-image")
    } finally {
        gpu().releaseTexture(tex)
    }
}

const BLACK = { r: 0, g: 0, b: 0 }
const WHITE = { r: 255, g: 255, b: 255 }

describe("Image tintColor and luminanceAsAlpha reach the pixels (#986)", () => {
    test("luminanceAsAlpha: black is see-through, white takes the tint (a mask thumbnail)", () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colours, theme-independent
        const p = renderImage("#ff0000", { luminanceAsAlpha: true, tintColor: "#ffffff" })
        expectPixel(p, LIGHT_X, ROW).toBeNear(WHITE, TOLERANCE)
        expectPixel(p, DARK_X, ROW).toBeNear({ r: 255, g: 0, b: 0 }, TOLERANCE)
    })

    test("luminanceAsAlpha with a coloured tint: the silhouette is the tint", () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colours, theme-independent
        const p = renderImage("#000000", { luminanceAsAlpha: true, tintColor: "#00ff00" })
        expectPixel(p, LIGHT_X, ROW).toBeNear({ r: 0, g: 255, b: 0 }, TOLERANCE)
        expectPixel(p, DARK_X, ROW).toBeNear(BLACK, TOLERANCE)
    })

    test("tintColor multiplies the texture: white becomes the tint, black stays black", () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colours, theme-independent
        const p = renderImage("#808080", { tintColor: "#0000ff" })
        expectPixel(p, LIGHT_X, ROW).toBeNear({ r: 0, g: 0, b: 255 }, TOLERANCE)
        expectPixel(p, DARK_X, ROW).toBeNear(BLACK, TOLERANCE)
    })

    test("no tint: the texture as it is", () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- pixel-pin fixture colours, theme-independent
        const p = renderImage("#ff0000", {})
        expectPixel(p, LIGHT_X, ROW).toBeNear(WHITE, TOLERANCE)
        expectPixel(p, DARK_X, ROW).toBeNear(BLACK, TOLERANCE)
    })
})
