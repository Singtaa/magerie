// 12 standalone Image nodes, each with a distinct 2048² embedded asset, so
// opening the doc forces 12 real PNG decode + GPU uploads. The refs are
// DISTINCT (`assets/pis-0.png` ... `pis-11.png`) so the TextureRegistry decode
// cache and in-flight coalescing (keyed by assetRef) can't collapse them.
// Solid colours keep the PNGs a few KB yet each still decodes to 16 MB.
//
// Check that async decode keeps the frame budget:
//   ./make-fixture.sh painted-image-stress
//   MAGERIE_UPDATE_SPIKE_US=5000 ./run.sh
//   # File > Open -> fixtures/painted-image-stress.mage, zoom-to-fit so every
//   # node decodes. A clean run prints NO "[UPDATE-SPIKE]" lines.

import { FixtureBuilder } from "./helpers"
import { assetRefFor } from "../assets"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph, DocumentHandle } from "../document"
import { createGPUContext } from "../pipeline"

const COUNT = 12
const CANVAS = 2048
const COLS = 4
const CELL = 320          // 240 px node + gap

/** Shared by `build()` and `embedAssets()`. */
function assetId(i: number): string {
    return `pis-${i}.png`
}

/** A hue sweep, so each node reads as its own colour. */
function colorFor(i: number): { r: number; g: number; b: number } {
    const hue = (i / COUNT) * 6
    const x = Math.round((1 - Math.abs((hue % 2) - 1)) * 255)
    if (hue < 1) return { r: 255, g: x, b: 0 }
    if (hue < 2) return { r: x, g: 255, b: 0 }
    if (hue < 3) return { r: 0, g: 255, b: x }
    if (hue < 4) return { r: 0, g: x, b: 255 }
    if (hue < 5) return { r: x, g: 0, b: 255 }
    return { r: 255, g: 0, b: x }
}

function solidPng(
    gpu: NonNullable<ReturnType<typeof createGPUContext>>,
    w: number,
    h: number,
    r: number,
    g: number,
    b: number,
): ArrayBuffer {
    // One native fill, not a QuickJS per-pixel loop over 4M pixels.
    const buf = new ArrayBuffer(w * h * 4)
    const packed = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0 // little-endian RGBA
    new Uint32Array(buf).fill(packed)
    const rgba = new Uint8Array(buf)

    const texId = gpu.createTextureFromRGBA(rgba, w, h)
    if (!gpu.encodeTextureToPng) {
        gpu.releaseTexture(texId)
        throw new Error("gpu.encodeTextureToPng unavailable - cannot build PNG assets")
    }
    const png = gpu.encodeTextureToPng(texId)
    gpu.releaseTexture(texId)
    if (!png) throw new Error("encodeTextureToPng returned nothing")
    // The encoder's view may sit inside a larger buffer; writeAsset wants a
    // plain ArrayBuffer.
    const out = new Uint8Array(png.byteLength)
    out.set(png)
    return out.buffer
}

export const paintedImageStressSpec: FixtureSpec = {
    name: "painted-image-stress",
    description: "12 standalone 2048² Image nodes for the #319 async-decode open-doc spike check",
    outputPath: "fixtures/painted-image-stress.mage",

    build(): DocumentGraph {
        const g = new FixtureBuilder()
        for (let i = 0; i < COUNT; i++) {
            g.addNode({
                type: "image",
                x: (i % COLS) * CELL,
                y: Math.floor(i / COLS) * CELL,
                label: `Canvas ${i + 1}`,
                params: {
                    assetRef: assetRefFor(assetId(i)),
                    canvasWidth: CANVAS,
                    canvasHeight: CANVAS,
                },
            })
        }
        return g.build()
    },

    embedAssets(handle: DocumentHandle): void {
        const gpu = createGPUContext()
        if (!gpu) {
            throw new Error(
                "painted-image-stress needs a GPU to encode its 2048² PNG assets - " +
                "run on a GPU-capable machine (the make-fixture binary is offscreen, not headless-CPU)",
            )
        }
        for (let i = 0; i < COUNT; i++) {
            const { r, g, b } = colorFor(i)
            const png = solidPng(gpu, CANVAS, CANVAS, r, g, b)
            handle.writeAsset(assetId(i), "importedImage", png)
        }
    },
}
