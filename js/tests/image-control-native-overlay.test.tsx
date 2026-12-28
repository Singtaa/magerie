// #137 Phase 4 — ImageControl renders the native composite overlay
// `<Image>` element on top of the base canvas image when
// `nativeOverlayTextureId` is provided. Falls back to no overlay when
// the prop is undefined.

import { describe, test, expect, mountTestHarness, getElement, elementExists } from "./framework"
import { ImageControl } from "../src/node-graph/controls"

function makeTextures() {
    const gpu = magerie.gpu!
    const base = gpu.createBlankTexture(8, 8, 255, 255, 255, 255)
    const overlay = gpu.createBlankTexture(8, 8, 0, 0, 0, 0)
    return { base, overlay }
}

describe("ImageControl — native composite overlay (#137 Phase 4)", () => {
    test("renders the overlay element when nativeOverlayTextureId is set", () => {
        const { base, overlay } = makeTextures()
        mountTestHarness(
            <ImageControl
                label="t"
                value=""
                outputTextureId={base}
                nativeOverlayTextureId={overlay}
                nativeOverlayTestID="overlay-X"
                imageTestID="base-X"
            />
        )
        expect(elementExists("base-X")).toBe(true)
        expect(elementExists("overlay-X")).toBe(true)
    })

    test("omits the overlay element when nativeOverlayTextureId is undefined", () => {
        const { base } = makeTextures()
        mountTestHarness(
            <ImageControl
                label="t"
                value=""
                outputTextureId={base}
                nativeOverlayTestID="overlay-X"
                imageTestID="base-X"
            />
        )
        expect(elementExists("base-X")).toBe(true)
        expect(elementExists("overlay-X")).toBe(false)
    })

    test("uses the default testID when none provided + overlay set", () => {
        const { base, overlay } = makeTextures()
        mountTestHarness(
            <ImageControl
                label="t"
                value=""
                outputTextureId={base}
                nativeOverlayTextureId={overlay}
                imageTestID="base-X"
            />
        )
        expect(elementExists("image-control-native-overlay")).toBe(true)
    })

    test("overlay does not render when activeTextureId is empty", () => {
        const { overlay } = makeTextures()
        // No outputTextureId AND no asset ref → activeTextureId is empty →
        // the entire image block is replaced by the placeholder "No image"
        // text, so the overlay never appears either.
        mountTestHarness(
            <ImageControl
                label="t"
                value=""
                nativeOverlayTextureId={overlay}
                nativeOverlayTestID="overlay-X"
                imageTestID="base-X"
            />
        )
        expect(elementExists("base-X")).toBe(false)
        expect(elementExists("overlay-X")).toBe(false)
    })
})
