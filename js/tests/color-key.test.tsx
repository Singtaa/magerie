// Color Key node semantics.
//
// These drive the CPU contract (gpu mocked as undefined) so the assertions can
// be exact byte values. The matching real-GPU/HLSL coverage - proving the
// shader actually runs and agrees with this contract - lives in
// filter-hlsl-gpu.test.tsx.

import { test, expect } from "./framework"
import { colorKeyNode } from "../src/nodes/filters/colorKey"
import type { ColorKeyParams } from "../src/node-types"
import type { ExecutionContext, NodeOutput, PortOutput, ImageHandle } from "../src/pipeline"
import { isWaiting } from "./test-helpers"

function cpuHandle(data: Uint8Array, width: number, height: number): ImageHandle {
    return { id: "cpu-in", width, height, refCount: 1, isGPU: false, data } as unknown as ImageHandle
}

function makeContext(inputs: Record<string, NodeOutput>): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "color-key-test",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 1, height: 1 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu: undefined,
    } as unknown as ExecutionContext
}

// One row of RGBA pixels in, one row of RGBA bytes out.
async function key(pixels: number[][], params: Partial<ColorKeyParams>): Promise<number[][]> {
    const n = pixels.length
    const data = new Uint8Array(n * 4)
    pixels.forEach((p, i) => {
        data[i * 4] = p[0]; data[i * 4 + 1] = p[1]; data[i * 4 + 2] = p[2]; data[i * 4 + 3] = p[3] ?? 255
    })
    const outputs: PortOutput[] = await colorKeyNode.execute(
        { ...colorKeyNode.getDefaultParams(), ...params },
        makeContext({ "in-image": { type: "image", handle: cpuHandle(data, n, 1) } }),
    )
    const out = outputs.find(o => o.output.type === "image")
    expect(out).toBeTruthy()
    if (!out || out.output.type !== "image") throw new Error("no image output")
    // With gpu undefined the executor hands back the CPU handle unchanged;
    // narrow on the isGPU discriminant to read its pixel buffer.
    const handle = out.output.handle
    if (handle.isGPU) throw new Error("expected a CPU handle from the mocked-gpu path")
    const bytes = handle.data
    return pixels.map((_, i) => [bytes[i * 4], bytes[i * 4 + 1], bytes[i * 4 + 2], bytes[i * 4 + 3]])
}

function expectClose(actual: number[], expected: number[], tol = 2) {
    for (let c = 0; c < expected.length; c++) {
        expect(Math.abs(actual[c] - expected[c])).toBeLessThanOrEqual(tol)
    }
}

const WHITE = [255, 255, 255, 255]
const BLACK = [0, 0, 0, 255]
const YELLOW = [255, 255, 0, 255]

test("colorKey: default white key drops white and keeps black", async () => {
    const [white, black] = await key([WHITE, BLACK], {})
    expect(white[3]).toBe(0)          // keyed out
    expect(black[3]).toBe(255)        // untouched
    expectClose(black, [0, 0, 0, 255])
})

test("colorKey: keyed-out pixels are premultiplied to RGB 0", async () => {
    const [white] = await key([WHITE], {})
    expectClose(white, [0, 0, 0, 0], 0)
})

test("colorKey: the max metric keeps saturated yellow opaque under a white key", async () => {
    // The reason `max` is the default: yellow is distance 1.0 from white under
    // max but only 0.577 under rgb, so a loose rgb tolerance would eat it.
    const [yellowMax] = await key([YELLOW], { metric: "max", tolerance: 0.6, softness: 0 })
    expect(yellowMax[3]).toBe(255)

    const [yellowRgb] = await key([YELLOW], { metric: "rgb", tolerance: 0.6, softness: 0 })
    expect(yellowRgb[3]).toBe(0)
})

test("colorKey: softness ramps alpha between tolerance and tolerance+softness", async () => {
    // Mid-gray sits 0.5 from white under max; with tolerance 0 / softness 1 the
    // ramp puts it at alpha ~= 0.5.
    const gray = [128, 128, 128, 255]
    const [mid] = await key([gray], { tolerance: 0, softness: 1 })
    expectClose([mid[3]], [127], 2)

    // Half-way into a narrower ramp: d=0.498, tolerance 0.4, softness 0.2 -> ~0.49
    const [narrow] = await key([gray], { tolerance: 0.4, softness: 0.2 })
    expectClose([narrow[3]], [125], 3)
})

test("colorKey: zero softness is a hard cut", async () => {
    const justInside = [242, 242, 242, 255]   // d = 0.051 from white
    const justOutside = [230, 230, 230, 255]  // d = 0.098 from white
    const [inside, outside] = await key([justInside, justOutside], { tolerance: 0.06, softness: 0 })
    expect(inside[3]).toBe(0)
    expect(outside[3]).toBe(255)
})

test("colorKey: invert keeps the keyed color and drops the rest", async () => {
    const [white, black] = await key([WHITE, BLACK], { invert: true })
    expect(white[3]).toBe(255)
    expectClose(white, [255, 255, 255, 255])
    expect(black[3]).toBe(0)
})

test("colorKey: matte output is the alpha as an opaque grayscale", async () => {
    const [white, black] = await key([WHITE, BLACK], { output: "matte" })
    expectClose(white, [0, 0, 0, 255], 0)          // keyed -> black matte, opaque
    expectClose(black, [255, 255, 255, 255], 0)    // kept -> white matte, opaque
})

test("colorKey: despill unmixes the key color out of the fringe", async () => {
    // A 50/50 mix of red under white: (255, 128, 128). Under a white key with
    // tolerance 0 / softness 1 that lands at alpha ~0.5, and the fringe still
    // carries the white lift in G and B.
    const fringe = [255, 128, 128, 255]
    const [raw] = await key([fringe], { tolerance: 0, softness: 1, despill: 0 })
    expectClose(raw, [127, 64, 64, 127])

    // Full despill inverts c = a*subject + (1-a)*key, recovering pure red.
    const [clean] = await key([fringe], { tolerance: 0, softness: 1, despill: 1 })
    expectClose(clean, [127, 0, 0, 127])

    // Half despill lands between the two.
    const [half] = await key([fringe], { tolerance: 0, softness: 1, despill: 0.5 })
    expectClose(half, [127, 32, 32, 127], 3)
})

test("colorKey: unmultiply recipe turns white smoke on black into straight white at alpha = brightness", async () => {
    // The Handbook recipe for smoke, fire or glow shot on black (After
    // Effects' Unmult): black key, max metric, tolerance 0, softness 1, full
    // despill. Alpha follows brightness (max channel), and the despill unmix
    // c / a recovers straight white from every gray.
    const recipe: Partial<ColorKeyParams> = { keyColor: "#000000", metric: "max", tolerance: 0, softness: 1, despill: 1 }
    const ramp = [0, 32, 64, 128, 192, 255]
    const out = await key(ramp.map(v => [v, v, v, 255]), recipe)
    ramp.forEach((v, i) => {
        const [r, g, b, a] = out[i]
        expectClose([a], [v], 1)                 // alpha = brightness
        // Premultiplied output: straight white means rgb == alpha.
        expectClose([r, g, b], [a, a, a], 1)
    })
    // Black is fully gone, with RGB premultiplied to 0.
    expectClose(out[0], [0, 0, 0, 0], 0)

    // Color keeps its hue: a dim orange flame (128, 64, 0) is alpha 0.5 and
    // straight (255, 128, 0), so premultiplied it reads back as itself.
    const [flame] = await key([[128, 64, 0, 255]], recipe)
    expectClose(flame, [128, 64, 0, 128], 2)

    // The despill is what unmixes: without it a mid-gray stays gray at half
    // alpha, so the smoke would darken whatever it lands on.
    const [gray] = await key([[128, 128, 128, 255]], { ...recipe, despill: 0 })
    expectClose(gray, [64, 64, 64, 128], 2)
})

test("colorKey: despill leaves fully opaque pixels alone", async () => {
    // Nothing of the key is mixed into an alpha-1 pixel, so the unmix is a no-op.
    const red = [255, 0, 0, 255]
    const [withDespill] = await key([red], { despill: 1 })
    const [without] = await key([red], { despill: 0 })
    expectClose(withDespill, without, 0)
})

test("colorKey: a premultiplied semi-transparent pixel keys on its straight color", async () => {
    // Stored RGB is premultiplied, so a 50%-covered WHITE antialiased edge (from
    // Text / SDF Shape / Alpha Merge) lands as (128,128,128,128). Unpremultiplied
    // that is pure white, so the default white key must remove it.
    // Reading the stored bytes as straight instead would measure it as mid-gray:
    // d = 0.498, far outside tolerance, leaving the halo AND darkening it to
    // (64,64,64,128) - the double-premultiply this test pins against.
    const premulWhiteEdge = [128, 128, 128, 128]
    const [keyed] = await key([premulWhiteEdge], {})
    expectClose(keyed, [0, 0, 0, 0], 1)

    // Same coverage, a color the key should NOT touch: premultiplied 50% red is
    // (128,0,0,128) -> straight (255,0,0). It stays fully covered, and its RGB
    // comes back out premultiplied exactly as it went in.
    const premulRedEdge = [128, 0, 0, 128]
    const [kept] = await key([premulRedEdge], {})
    expectClose(kept, [128, 0, 0, 128], 1)
})

test("colorKey: an already transparent pixel is never resurrected", async () => {
    const transparentBlack = [0, 0, 0, 0]
    const halfBlack = [0, 0, 0, 128]
    const [gone, half] = await key([transparentBlack, halfBlack], {})
    expect(gone[3]).toBe(0)
    expect(half[3]).toBe(128)   // input alpha carried through, key says opaque
})

test("colorKey: chroma metric absorbs shading that the max metric rejects", async () => {
    // Pure green key. A green shaded to 75% is 0.251 away under `max` but only
    // 0.208 under `chroma`, so a 0.22 tolerance discriminates the two metrics.
    const shadedGreen = [0, 191, 0, 255]
    const params = { keyColor: "#00ff00", tolerance: 0.22, softness: 0 }

    const [chromaKeyed] = await key([shadedGreen], { ...params, metric: "chroma" })
    expect(chromaKeyed[3]).toBe(0)

    const [maxKept] = await key([shadedGreen], { ...params, metric: "max" })
    expect(maxKept[3]).toBe(255)

    // Black must stay opaque under chroma (it is 0.83 from green's chroma).
    const [black] = await key([BLACK], { ...params, metric: "chroma" })
    expect(black[3]).toBe(255)
})

test("colorKey: keying a non-white color leaves the others opaque", async () => {
    const red = [255, 0, 0, 255]
    const green = [0, 255, 0, 255]
    const [keyedRed, keptGreen, keptWhite] = await key([red, green, WHITE], { keyColor: "#ff0000", softness: 0 })
    expect(keyedRed[3]).toBe(0)
    expect(keptGreen[3]).toBe(255)
    expect(keptWhite[3]).toBe(255)
})

test("colorKey: missing input waits instead of throwing, on both outputs", async () => {
    const outputs = await colorKeyNode.execute(colorKeyNode.getDefaultParams(), makeContext({}))
    expect(outputs.map(o => o.portId)).toEqual(["out-image", "out-matte"])
    expect(outputs.every(o => isWaiting(o.output))).toBe(true)
})
