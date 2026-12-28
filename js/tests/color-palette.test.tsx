// Color Palette Node Tests
// Tests for k-means clustering, node execution, and port visibility

import { describe, describeIf, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { extractPalette } from "../src/nodes/filters/colorPalette/kmeans"
import { colorPaletteNode } from "../src/nodes/filters/colorPalette"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { isPortVisibleForParams } from "../src/graph-model"
import type { Port } from "../src/graph-model"

// k-means Clustering Tests

describe("extractPalette (k-means)", () => {
    // Create a solid red image (4x4 = 16 pixels)
    function makeSolidImage(r: number, g: number, b: number, a = 255, pixels = 16): Uint8Array {
        const data = new Uint8Array(pixels * 4)
        for (let i = 0; i < pixels; i++) {
            data[i * 4] = r
            data[i * 4 + 1] = g
            data[i * 4 + 2] = b
            data[i * 4 + 3] = a
        }
        return data
    }

    // Create image with two distinct halves
    function makeTwoColorImage(
        r1: number, g1: number, b1: number,
        r2: number, g2: number, b2: number,
        halfSize = 50,
    ): Uint8Array {
        const total = halfSize * 2
        const data = new Uint8Array(total * 4)
        for (let i = 0; i < halfSize; i++) {
            data[i * 4] = r1; data[i * 4 + 1] = g1; data[i * 4 + 2] = b1; data[i * 4 + 3] = 255
        }
        for (let i = halfSize; i < total; i++) {
            data[i * 4] = r2; data[i * 4 + 1] = g2; data[i * 4 + 2] = b2; data[i * 4 + 3] = 255
        }
        return data
    }

    test("extracts single color from solid image", () => {
        const data = makeSolidImage(255, 0, 0)
        const result = extractPalette(data, 1, 1000, true, "frequency")
        expect(result.length).toBe(1)
        // Should be close to red
        expect(result[0].r).toBeGreaterThan(0.9)
        expect(result[0].g).toBeLessThan(0.1)
        expect(result[0].b).toBeLessThan(0.1)
    })

    test("extracts two colors from two-color image", () => {
        const data = makeTwoColorImage(255, 0, 0, 0, 0, 255)
        const result = extractPalette(data, 2, 1000, true, "frequency")
        expect(result.length).toBe(2)

        // Both colors should be near-equal weight
        expect(result[0].weight).toBeGreaterThan(0.3)
        expect(result[1].weight).toBeGreaterThan(0.3)

        // Should have one reddish and one bluish (order depends on random init)
        const hasRed = result.some(c => c.r > 0.7 && c.b < 0.3)
        const hasBlue = result.some(c => c.b > 0.7 && c.r < 0.3)
        expect(hasRed).toBe(true)
        expect(hasBlue).toBe(true)
    })

    test("respects k parameter", () => {
        const data = makeSolidImage(128, 128, 128)
        const result = extractPalette(data, 5, 1000, true, "frequency")
        expect(result.length).toBe(5)
    })

    test("ignores transparent pixels when flag is set", () => {
        // All transparent pixels except one red pixel
        const data = new Uint8Array(20 * 4)
        for (let i = 0; i < 19; i++) {
            data[i * 4] = 0; data[i * 4 + 1] = 255; data[i * 4 + 2] = 0; data[i * 4 + 3] = 0 // transparent green
        }
        data[19 * 4] = 255; data[19 * 4 + 1] = 0; data[19 * 4 + 2] = 0; data[19 * 4 + 3] = 255 // opaque red

        const result = extractPalette(data, 1, 1000, true, "frequency")
        // Should be red (the only opaque pixel)
        expect(result[0].r).toBeGreaterThan(0.8)
        expect(result[0].g).toBeLessThan(0.2)
    })

    test("includes transparent pixels when flag is off", () => {
        const data = makeSolidImage(0, 255, 0, 0) // all transparent green
        const result = extractPalette(data, 1, 1000, false, "frequency")
        // Should be greenish
        expect(result[0].g).toBeGreaterThan(0.5)
    })

    test("sort by lightness produces ascending order", () => {
        const data = makeTwoColorImage(255, 255, 255, 0, 0, 0)
        const result = extractPalette(data, 2, 1000, true, "lightness")
        expect(result[0].lightness).toBeLessThan(result[1].lightness)
    })

    test("handles empty image (all transparent)", () => {
        const data = makeSolidImage(0, 0, 0, 0)
        const result = extractPalette(data, 3, 1000, true, "frequency")
        // Should return k results (padded)
        expect(result.length).toBe(3)
    })
})

// Port Visibility Tests

describe("port visibleWhen", () => {
    function makePort(visibleWhen?: Port["visibleWhen"]): Port {
        return { id: "test-port", name: "Test", type: "color", visibleWhen }
    }

    test("port with no visibleWhen is always visible", () => {
        const port = makePort()
        expect(isPortVisibleForParams(port, {})).toBe(true)
        expect(isPortVisibleForParams(port, undefined)).toBe(true)
    })

    test("port with min condition checks numeric value", () => {
        const port = makePort({ param: "count", min: 3 })
        expect(isPortVisibleForParams(port, { count: 1 })).toBe(false)
        expect(isPortVisibleForParams(port, { count: 2 })).toBe(false)
        expect(isPortVisibleForParams(port, { count: 3 })).toBe(true)
        expect(isPortVisibleForParams(port, { count: 12 })).toBe(true)
    })

    test("port with values condition checks exact match", () => {
        const port = makePort({ param: "mode", values: ["a", "b"] })
        expect(isPortVisibleForParams(port, { mode: "a" })).toBe(true)
        expect(isPortVisibleForParams(port, { mode: "b" })).toBe(true)
        expect(isPortVisibleForParams(port, { mode: "c" })).toBe(false)
    })

    test("port visibility with missing params returns false for min", () => {
        const port = makePort({ param: "count", min: 2 })
        expect(isPortVisibleForParams(port, undefined)).toBe(false)
        expect(isPortVisibleForParams(port, {})).toBe(false)
    })

    test("min condition coerces string values to numbers", () => {
        const port = makePort({ param: "outputCount", min: 3 })
        expect(isPortVisibleForParams(port, { outputCount: "4" })).toBe(true)
        expect(isPortVisibleForParams(port, { outputCount: "2" })).toBe(false)
        expect(isPortVisibleForParams(port, { outputCount: "3" })).toBe(true)
    })
})

// Color Palette Node Definition Tests

describe("colorPalette node definition", () => {
    test("has correct type and category", () => {
        expect(colorPaletteNode.type).toBe("colorPalette")
        expect(colorPaletteNode.category).toBe("FILTERS")
    })

    test("has 1 image input, 12 color outputs and the Image output", () => {
        expect(colorPaletteNode.ports.inputs.length).toBe(1)
        expect(colorPaletteNode.ports.inputs[0].type).toBe("image")
        const outs = colorPaletteNode.ports.outputs
        expect(outs.length).toBe(13)
        for (const port of outs.slice(0, 12)) {
            expect(port.type).toBe("color")
        }
        // The Image output (color-palette-image.test.tsx) comes last.
        expect(outs[12].id).toBe("out-image")
    })

    test("first output has no visibleWhen (always visible)", () => {
        expect(colorPaletteNode.ports.outputs[0].visibleWhen).toBe(undefined)
    })

    test("output 5 requires outputCount >= 5", () => {
        const port5 = colorPaletteNode.ports.outputs[4]
        expect(port5.visibleWhen).toEqual({ param: "outputCount", min: 5 })
    })

    test("default params has outputCount 4", () => {
        const defaults = colorPaletteNode.getDefaultParams()
        expect(defaults.outputCount).toBe(4)
        expect(defaults.sortBy).toBe("frequency")
    })

    test("execute returns empty when no image input", async () => {
        const context = createMockContext({ outputSize: { width: 512, height: 512 } })
        const result = await colorPaletteNode.execute(
            colorPaletteNode.getDefaultParams(),
            context as any
        )
        // 4 = default outputCount, plus the Image output
        expect(result.length).toBe(5)
        expect(result[0].output.type).toBe("empty")
    })

    test("execute extracts colors from CPU pixel data", async () => {
        // Create a 4x4 red image as CPU handle
        const width = 4, height = 4
        const data = new Uint8Array(width * height * 4)
        for (let i = 0; i < width * height; i++) {
            data[i * 4] = 255; data[i * 4 + 1] = 0; data[i * 4 + 2] = 0; data[i * 4 + 3] = 255
        }

        const context = createMockContext({
            getInput: (portId: string) => {
                if (portId === "in-image") {
                    return {
                        type: "image" as const,
                        handle: { id: "test", width, height, refCount: 1, data, isGPU: false },
                    }
                }
                return null
            },
            outputSize: { width, height },
        })

        const params = { ...colorPaletteNode.getDefaultParams(), outputCount: 2 }
        const result = await colorPaletteNode.execute(params, context as any)

        // 2 colors plus the Image output (an error here: no GPU in this context)
        expect(result.filter(r => r.portId.startsWith("out-color-")).length).toBe(2)
        expect(result[0].output.type).toBe("color")
        if (result[0].output.type === "color") {
            // Should be close to red
            expect(result[0].output.r).toBeGreaterThan(0.8)
            expect(result[0].output.g).toBeLessThan(0.2)
            expect(result[0].output.b).toBeLessThan(0.2)
        }
    })
})

// Native extraction on every platform (#891)

// Windows had no native palette: D2DRenderer::ResizeAndReadTexture was a stub
// that returned false, so the node read the whole image back and ran k-means
// in QuickJS. The image here is four flat colours in vertical bands whose
// edges fall on the 64 px downsample's grid (256 / 64 = 4, every edge a
// multiple of 16 px). The downsample then holds those four colours alone, and
// k-means finds them whatever its random start: the palette is known exactly,
// so every platform must give the same one.
const BANDS: Array<{ rgb: [number, number, number]; units: number }> = [
    { rgb: [200, 40, 50], units: 7 },
    { rgb: [30, 150, 70], units: 5 },
    { rgb: [40, 60, 190], units: 3 },
    { rgb: [230, 210, 40], units: 1 },
]
const BAND_SIZE = 256
const BAND_UNITS = 16

function bandPixels(): Uint8Array {
    const px = new Uint8Array(BAND_SIZE * BAND_SIZE * 4)
    for (let x = 0; x < BAND_SIZE; x++) {
        let unit = Math.floor(x / (BAND_SIZE / BAND_UNITS))
        let band = 0
        while (unit >= BANDS[band].units) { unit -= BANDS[band].units; band++ }
        const [r, g, b] = BANDS[band].rgb
        for (let y = 0; y < BAND_SIZE; y++) {
            const i = (y * BAND_SIZE + x) * 4
            px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255
        }
    }
    return px
}

type NativeColor = { r: number; g: number; b: number; weight: number }

// What differs from the bands, by frequency: [] when the palette is theirs.
function paletteMismatches(palette: NativeColor[] | undefined): string[] {
    if (!palette || palette.length !== BANDS.length) return [`${palette?.length ?? 0} colours, not ${BANDS.length}`]
    const out: string[] = []
    BANDS.forEach((band, i) => {
        const c = palette[i]
        const got = [c.r, c.g, c.b].map(v => Math.round(v * 255))
        const weight = band.units / BAND_UNITS
        if (got.some((v, k) => Math.abs(v - band.rgb[k]) > 1) || Math.abs(c.weight - weight) > 0.01) {
            out.push(`#${i + 1}: ${got.join(",")} @ ${c.weight.toFixed(3)}, not ${band.rgb.join(",")} @ ${weight}`)
        }
    })
    return out
}

describeIf(isGPUAvailable(), "Color Palette extracts natively on every platform (#891)", () => {
    test("an uploaded image's palette is its four colours, by how much each covers", () => {
        const gpu = magerie.gpu!
        const tex = gpu.createTextureFromRGBA(bandPixels(), BAND_SIZE, BAND_SIZE)
        try {
            expect(paletteMismatches(gpu.extractColorPalette(tex, 64, 4, 0, 1))).toEqual([])
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("a decoded PNG of it gives the same palette", () => {
        const gpu = magerie.gpu!
        const uploaded = gpu.createTextureFromRGBA(bandPixels(), BAND_SIZE, BAND_SIZE)
        const path = magerie.fs.join(magerie.fs.tempDir, `palette-891-${Date.now()}.png`)
        const exported = gpu.exportTexture(uploaded, path, "png", 100)
        gpu.releaseTexture(uploaded)
        expect(exported).toBe(true)
        const bytes = magerie.fs.readFileBuffer(path)
        magerie.fs.delete(path)
        expect(bytes.ok).toBe(true)
        if (!bytes.ok) return
        // A decoded image is the texture an imported photo gives the node
        // (BGRA8 on Windows, where the compute resize does not read it).
        const decoded = gpu.loadImageFromBytes(bytes.value)
        expect(decoded?.width).toBe(BAND_SIZE)
        if (!decoded) return
        try {
            expect(paletteMismatches(gpu.extractColorPalette(decoded.textureId, 64, 4, 0, 1))).toEqual([])
        } finally {
            gpu.releaseTexture(decoded.textureId)
        }
    })

    test("the node takes the native path: no full readback, no JS k-means", async () => {
        const gpu = createGPUContext()!
        const tex = gpu.createTextureFromRGBA(bandPixels(), BAND_SIZE, BAND_SIZE)
        let readbacks = 0
        const counted = Object.assign(Object.create(gpu) as typeof gpu, {
            readbackTexture: (id: string) => { readbacks++; return gpu.readbackTexture(id) },
        })
        const context = createMockContext({
            nodeId: "palette-891",
            getInput: (portId: string) => portId === "in-image"
                ? { type: "image" as const, handle: { id: tex, width: BAND_SIZE, height: BAND_SIZE, refCount: 1, isGPU: true, textureId: tex } }
                : null,
            outputSize: { width: BAND_SIZE, height: BAND_SIZE },
            gpu: counted,
        })
        const made: string[] = []
        try {
            const result = await colorPaletteNode.execute(colorPaletteNode.getDefaultParams(), context as never)
            for (const r of result) {
                const out = r.output as { type: string; handle?: { isGPU?: boolean; textureId?: string } }
                if (out.type === "image" && out.handle?.isGPU && out.handle.textureId) made.push(out.handle.textureId)
            }
            const colors = result.filter(r => r.portId.startsWith("out-color-")).map(r => r.output)
            // Liveness: the node made its four colours.
            expect(colors.map(c => c.type)).toEqual(["color", "color", "color", "color"])
            expect(readbacks).toBe(0)
        } finally {
            for (const id of made) gpu.releaseTexture(id)
            gpu.releaseTexture(tex)
        }
    })
})

// The same image gives the same palette (#908)

// Both k-means paths started from a random seed (std::random_device natively,
// Math.random in JS), so one smooth image gave 16 different palettes in 20
// runs: the swatches jumped on every upstream tick and on reopen, and the Mac
// and Windows could not agree. The image stands in for an ordinary photo (no
// licensed photograph ships in the repo): a landscape drawn with integer
// arithmetic only, so its bytes are the same on every platform.
function photoPixels(size: number): Uint8Array {
    const px = new Uint8Array(size * size * 4)
    const clamp = (v: number) => Math.max(0, Math.min(255, v))
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            // The scene is laid out on a 256 grid whatever the size.
            const u = Math.floor(x * 256 / size)
            const v = Math.floor(y * 256 / size)
            const t = Math.imul((u * 73856093) ^ (v * 19349663), 83492791) >>> 27   // texture, 0-31
            const horizon = 100 + (Math.abs(((u * 3) % 160) - 80) >> 2)
            const grassTop = 150 + (Math.abs((u % 128) - 64) >> 3)
            const sun = (u - 184) * (u - 184) + (v - 56) * (v - 56)
            let r: number, g: number, b: number
            if (v < horizon) {
                r = 60 + v; g = 120 + ((v * 3) >> 2); b = 225 - (v >> 2)
                if (sun < 18 * 18) {
                    r = 255; g = 238; b = 190
                } else if (sun < 34 * 34) {
                    const w = Math.floor((34 * 34 - sun) * 255 / (34 * 34 - 18 * 18))
                    r = (r * (255 - w) + 255 * w) >> 8
                    g = (g * (255 - w) + 210 * w) >> 8
                    b = (b * (255 - w) + 150 * w) >> 8
                }
            } else if (v < grassTop) {
                const shade = (v - horizon) >> 1
                r = 95 + t - shade; g = 85 + t - shade; b = 120 + t - shade
            } else if (u < 110 && v < 200) {
                r = 40 + (t >> 1) + ((200 - v) >> 2); g = 95 + t + ((200 - v) >> 2); b = 150 + t
            } else if (u >= 150 && u < 210 && v >= 170 && v < 215) {
                r = 175 + (t >> 2); g = 45; b = 40
            } else if (v >= 150 && v < 170 && Math.abs(u - 180) * 2 < (v - 150) * 3) {
                r = 85; g = 45; b = 30
            } else {
                r = 55 + t + ((255 - v) >> 3); g = 120 + 2 * t - ((v - 150) >> 2); b = 35 + (t >> 1)
            }
            const i = (y * size + x) * 4
            px[i] = clamp(r); px[i + 1] = clamp(g); px[i + 2] = clamp(b); px[i + 3] = 255
        }
    }
    return px
}

function paletteKey(palette: Array<{ r: number; g: number; b: number; weight: number }>): string {
    return palette.map(c => [c.r, c.g, c.b].map(v => Math.round(v * 255)).join(",") + "@" + c.weight.toFixed(3)).join(" | ")
}

// Distinct palettes over `runs` extractions, most frequent first.
function distinctPalettes(runs: number, extract: () => Array<{ r: number; g: number; b: number; weight: number }>): string[] {
    const seen = new Map<string, number>()
    for (let i = 0; i < runs; i++) {
        const key = paletteKey(extract())
        seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    return [...seen].sort((a, b) => b[1] - a[1]).map(([key, n]) => `${n}x ${key}`)
}

describe("Color Palette: the same image gives the same palette (#908)", () => {
    test("the JS k-means gives one palette over 20 runs", () => {
        const px = photoPixels(64)
        expect(distinctPalettes(20, () => extractPalette(px, 4, 4096, true, "frequency"))).toHaveLength(1)
    })
})

describeIf(isGPUAvailable(), "Color Palette: the native palette is stable and the same on every platform (#908)", () => {
    test("the native k-means gives one palette over 20 runs", () => {
        const gpu = magerie.gpu!
        const tex = gpu.createTextureFromRGBA(photoPixels(256), 256, 256)
        try {
            expect(distinctPalettes(20, () => gpu.extractColorPalette(tex, 64, 6, 0, 1) ?? [])).toHaveLength(1)
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("the photo's palette is the one the Mac gives", () => {
        const gpu = magerie.gpu!
        const tex = gpu.createTextureFromRGBA(photoPixels(256), 256, 256)
        try {
            const got = (gpu.extractColorPalette(tex, 64, 6, 0, 1) ?? []).map(c => ({
                rgb: [c.r, c.g, c.b].map(v => Math.round(v * 255)),
                weight: c.weight,
            }))
            // Within one 8-bit level and 0.2% of coverage: the downsample is
            // the same kernel on both, but Metal and D3D may round a texel
            // differently.
            const near = got.length === PHOTO_PALETTE.length && got.every((c, i) =>
                c.rgb.every((v, k) => Math.abs(v - PHOTO_PALETTE[i].rgb[k]) <= 1)
                && Math.abs(c.weight - PHOTO_PALETTE[i].weight) <= 0.002)
            const list = (p: Array<{ rgb: number[]; weight: number }>) =>
                p.map(c => `${c.rgb.join(",")} @ ${c.weight.toFixed(4)}`).join(" | ")
            expect(near ? "" : `got ${list(got)}; the Mac gives ${list(PHOTO_PALETTE)}`).toBe("")
        } finally {
            gpu.releaseTexture(tex)
        }
    })
})

// Recorded on the Mac (k 6, 64 px, frequency order); every platform must give
// it. Sky, grass, mountains, pale sky, the red house and the sun.
const PHOTO_PALETTE: Array<{ rgb: [number, number, number]; weight: number }> = [
    { rgb: [87, 142, 204], weight: 0.3577 },
    { rgb: [75, 135, 45], weight: 0.2727 },
    { rgb: [100, 91, 126], weight: 0.1672 },
    { rgb: [152, 189, 199], weight: 0.1138 },
    { rgb: [162, 49, 36], weight: 0.0464 },
    { rgb: [216, 194, 154], weight: 0.0422 },
]
