// Compositor blend-mode parity (#199 step 1)
//
// Locks the layer compositor's pixels for every blend mode × opacity ×
// base-alpha combination. The hash IS the spec: any future implementation
// (fused shader, TBDR tile-shader render pass, FP16 working space) must
// produce identical hashes for these inputs.
//
// Target: `composeLayerRange` (`js/src/nodes/io/image/layers/compositing.ts`),
// the JS-pipeline entry point, on the real GPU (the Metal/D3D11 compute
// kernels, not a mock).
//
// Hash: FNV-1a 32-bit over a step-4 subsampled RGBA grid: 256 sample points
// of a 64×64 canvas per permutation, fast and deterministic.
//
// Permutations: 22 blend modes (Normal..LinearBurn, layer-applicable only)
// × 3 opacities (1.0, 0.5, 0.25) × 2 base alphas (opaque, partial) = 132.
//
// A missing expected hash fails with the actual one in its message: paste it
// into EXPECTED_HASHES below and re-run.

import { describe, test, expect } from "./framework"
import { composeLayers } from "../src/nodes"
import type { Layer } from "../src/nodes/io/image/layers"
import type { BlendMode } from "../src/nodes/blend"
import type { CompositingGPU } from "../src/nodes/io/image/layers/types"

const W = 64
const H = 64

// FNV-1a 32-bit hash over a step-4 subsampled RGBA grid. Stable across
// platforms; matches output exactly for identical pixel data.
function hashTextureSubsample(textureId: string, step: number = 4): string {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu unavailable")
    const readback = gpu.readbackTexture(textureId)
    if (!readback) throw new Error(`readbackTexture failed for ${textureId}`)
    let hash = 0x811c9dc5 | 0   // FNV offset basis
    const prime = 0x01000193
    for (let y = 0; y < readback.height; y += step) {
        for (let x = 0; x < readback.width; x += step) {
            const idx = (y * readback.width + x) * 4
            for (let c = 0; c < 4; c++) {
                hash ^= readback.data[idx + c]
                hash = Math.imul(hash, prime)
            }
        }
    }
    return (hash >>> 0).toString(16).padStart(8, "0")
}

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id,
        name: id,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

// Real-GPU adapter implementing the CompositingGPU subset. Lives here
// (not shared with image/definition.ts) so the test is decoupled from
// the production pipeline plumbing.
function realCompositingGPU(): CompositingGPU {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu unavailable")
    return {
        createBlankTexture: (w, h, r, g, b, a) => gpu.createBlankTexture(w, h, r, g, b, a),
        blendTextures: (baseId, topId, blendMode, opacity) =>
            gpu.blendTextures(baseId, topId, blendMode, opacity),
        blendTexturesMasked: (baseId, topId, maskId, blendMode, opacity, maskMode) =>
            gpu.blendTexturesMasked(baseId, topId, maskId, blendMode, opacity, maskMode),
        blendTexturesRegion: (destId, baseId, topId, blendMode, opacity, x, y, w, h) =>
            gpu.blendTexturesRegion(destId, baseId, topId, blendMode, opacity, x, y, w, h),
        releaseTexture: (id) => gpu.releaseTexture(id),
        retainTexture: (id) => gpu.retainTexture(id),
        hasTexture: (id) => gpu.hasTexture(id),
        getTextureSize: (id) => gpu.getTextureSize(id),
        compositeLayers: (entries, w, h) => gpu.compositeLayers(entries, w, h),
    }
}

// The 22 layer-applicable blend modes. Erase (id 6) is brush-only and
// doesn't appear in BLEND_MODE_MAP. Matches the iteration order in
// `BLEND_MODE_MAP` (js/src/nodes/blend/blendUtils.ts:11).
const BLEND_MODES: ReadonlyArray<BlendMode> = [
    "normal", "multiply", "screen", "overlay", "add", "subtract",
    "softLight", "hardLight", "colorDodge", "colorBurn",
    "darken", "lighten", "difference", "exclusion",
    "hue", "saturation", "color", "luminosity",
    "vividLight", "linearLight", "pinLight", "linearBurn",
]

const OPACITIES = [1.0, 0.5, 0.25] as const

// Two scenes per mode:
//   "opaque":  base = opaque red (1, 0, 0, 1), top = opaque blue (0, 0, 1, 1)
//   "partial": base = half-alpha red (0.5, 0, 0, 0.5 premul), top = opaque blue
// Partial-alpha exercises the W3C source-over fallback path (where base.a
// is small, source bypasses the blend) — MetalRenderer.mm:1399-1403.
type Scene = "opaque" | "partial"
const SCENES: ReadonlyArray<Scene> = ["opaque", "partial"]

function buildScene(scene: Scene): { baseTexId: string; topTexId: string } {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu unavailable")
    // Note: createBlankTexture writes PREMULTIPLIED alpha (see
    // MetalRenderer.mm:2635 — "Premultiply alpha"). For a half-alpha
    // red we pass (1, 0, 0, 0.5) and the kernel writes (0.5, 0, 0, 0.5).
    const baseTexId = scene === "opaque"
        ? gpu.createBlankTexture(W, H, 1, 0, 0, 1)
        : gpu.createBlankTexture(W, H, 1, 0, 0, 0.5)
    const topTexId = gpu.createBlankTexture(W, H, 0, 0, 1, 1)
    return { baseTexId, topTexId }
}

// Expected hashes: the current implementation's pixel output, captured
// 2026-05-19 against the per-pass `BlendTextures` kernel
// (MetalRenderer.mm:1283-1365). Future implementations (#197 fused
// compositor, #199 step 6 TBDR tile path) must reproduce these bytes.
//
// Key format: `${mode}|${opacity}|${scene}`
//
// Known collisions on this trivial scene (red base + blue top), NOT bugs: the
// scene does not exercise enough of the math, and the hashes still guard
// against any change to pixel output.
//   • Overlay/ColorDodge/ColorBurn/Saturation/Subtract/SoftLight/
//     VividLight all collapse to `39db7fc5` at opacity 0.25/0.5/1.0 on an
//     opaque base: with base.r=1 and top.r=0 the per-channel math
//     degenerates to "base wins" for several non-linear modes. A gradient
//     base + gradient top would widen the spec (tracked for follow-up).
//   • normal/hardLight/linearLight/pinLight also collide at opacity 1,
//     since top.r=0 adds nothing to base's red channel.
const EXPECTED_HASHES: Record<string, string> = {
    "normal|1|opaque": "feba67c5",
    "normal|1|partial": "feba67c5",
    "normal|0.5|opaque": "cc3705c5",
    "normal|0.5|partial": "852705c5",
    "normal|0.25|opaque": "44ab7fc5",
    "normal|0.25|partial": "17596dc5",
    "multiply|1|opaque": "0c3705c5",
    "multiply|1|partial": "460267c5",
    "multiply|0.5|opaque": "2b3705c5",
    "multiply|0.5|partial": "b4ea67c5",
    "multiply|0.25|opaque": "7bff7fc5",
    "multiply|0.25|partial": "55596dc5",
    "screen|1|opaque": "509905c5",
    "screen|1|partial": "892267c5",
    "screen|0.5|opaque": "72137fc5",
    "screen|0.5|partial": "1eb705c5",
    "screen|0.25|opaque": "9d2f7fc5",
    "screen|0.25|partial": "08a96dc5",
    "overlay|1|opaque": "39db7fc5",
    "overlay|1|partial": "99ba67c5",
    "overlay|0.5|opaque": "39db7fc5",
    "overlay|0.5|partial": "dcd667c5",
    "overlay|0.25|opaque": "39db7fc5",
    "overlay|0.25|partial": "11096dc5",
    "add|1|opaque": "509905c5",
    "add|1|partial": "892267c5",
    "add|0.5|opaque": "72137fc5",
    "add|0.5|partial": "1eb705c5",
    "add|0.25|opaque": "9d2f7fc5",
    "add|0.25|partial": "08a96dc5",
    "subtract|1|opaque": "39db7fc5",
    "subtract|1|partial": "99ba67c5",
    "subtract|0.5|opaque": "39db7fc5",
    "subtract|0.5|partial": "dcd667c5",
    "subtract|0.25|opaque": "39db7fc5",
    "subtract|0.25|partial": "11096dc5",
    "softLight|1|opaque": "39db7fc5",
    "softLight|1|partial": "99ba67c5",
    "softLight|0.5|opaque": "39db7fc5",
    "softLight|0.5|partial": "dcd667c5",
    "softLight|0.25|opaque": "39db7fc5",
    "softLight|0.25|partial": "11096dc5",
    "hardLight|1|opaque": "feba67c5",
    "hardLight|1|partial": "feba67c5",
    "hardLight|0.5|opaque": "cc3705c5",
    "hardLight|0.5|partial": "852705c5",
    "hardLight|0.25|opaque": "44ab7fc5",
    "hardLight|0.25|partial": "17596dc5",
    "colorDodge|1|opaque": "39db7fc5",
    "colorDodge|1|partial": "99ba67c5",
    "colorDodge|0.5|opaque": "39db7fc5",
    "colorDodge|0.5|partial": "dcd667c5",
    "colorDodge|0.25|opaque": "39db7fc5",
    "colorDodge|0.25|partial": "11096dc5",
    "colorBurn|1|opaque": "39db7fc5",
    "colorBurn|1|partial": "99ba67c5",
    "colorBurn|0.5|opaque": "39db7fc5",
    "colorBurn|0.5|partial": "dcd667c5",
    "colorBurn|0.25|opaque": "39db7fc5",
    "colorBurn|0.25|partial": "11096dc5",
    "darken|1|opaque": "0c3705c5",
    "darken|1|partial": "460267c5",
    "darken|0.5|opaque": "2b3705c5",
    "darken|0.5|partial": "b4ea67c5",
    "darken|0.25|opaque": "7bff7fc5",
    "darken|0.25|partial": "55596dc5",
    "lighten|1|opaque": "509905c5",
    "lighten|1|partial": "892267c5",
    "lighten|0.5|opaque": "72137fc5",
    "lighten|0.5|partial": "1eb705c5",
    "lighten|0.25|opaque": "9d2f7fc5",
    "lighten|0.25|partial": "08a96dc5",
    "difference|1|opaque": "509905c5",
    "difference|1|partial": "892267c5",
    "difference|0.5|opaque": "72137fc5",
    "difference|0.5|partial": "1eb705c5",
    "difference|0.25|opaque": "9d2f7fc5",
    "difference|0.25|partial": "08a96dc5",
    "exclusion|1|opaque": "509905c5",
    "exclusion|1|partial": "892267c5",
    "exclusion|0.5|opaque": "72137fc5",
    "exclusion|0.5|partial": "1eb705c5",
    "exclusion|0.25|opaque": "9d2f7fc5",
    "exclusion|0.25|partial": "08a96dc5",
    "hue|1|opaque": "c448f5c5",
    "hue|1|partial": "2224d1c5",
    "hue|0.5|opaque": "b0b8e5c5",
    "hue|0.5|partial": "f0d8dbc5",
    "hue|0.25|opaque": "3990dbc5",
    "hue|0.25|partial": "5e1077c5",
    "saturation|1|opaque": "39db7fc5",
    "saturation|1|partial": "99ba67c5",
    "saturation|0.5|opaque": "39db7fc5",
    "saturation|0.5|partial": "dcd667c5",
    "saturation|0.25|opaque": "39db7fc5",
    "saturation|0.25|partial": "11096dc5",
    "color|1|opaque": "c448f5c5",
    "color|1|partial": "2224d1c5",
    "color|0.5|opaque": "b0b8e5c5",
    "color|0.5|partial": "f0d8dbc5",
    "color|0.25|opaque": "3990dbc5",
    "color|0.25|partial": "5e1077c5",
    "luminosity|1|opaque": "e0693dc5",
    "luminosity|1|partial": "44611bc5",
    "luminosity|0.5|opaque": "fd2f05c5",
    "luminosity|0.5|partial": "aa7de7c5",
    "luminosity|0.25|opaque": "4099b5c5",
    "luminosity|0.25|partial": "7a498dc5",
    "vividLight|1|opaque": "39db7fc5",
    "vividLight|1|partial": "99ba67c5",
    "vividLight|0.5|opaque": "39db7fc5",
    "vividLight|0.5|partial": "dcd667c5",
    "vividLight|0.25|opaque": "39db7fc5",
    "vividLight|0.25|partial": "11096dc5",
    "linearLight|1|opaque": "feba67c5",
    "linearLight|1|partial": "feba67c5",
    "linearLight|0.5|opaque": "cc3705c5",
    "linearLight|0.5|partial": "852705c5",
    "linearLight|0.25|opaque": "44ab7fc5",
    "linearLight|0.25|partial": "17596dc5",
    "pinLight|1|opaque": "feba67c5",
    "pinLight|1|partial": "feba67c5",
    "pinLight|0.5|opaque": "cc3705c5",
    "pinLight|0.5|partial": "852705c5",
    "pinLight|0.25|opaque": "44ab7fc5",
    "pinLight|0.25|partial": "17596dc5",
    "linearBurn|1|opaque": "0c3705c5",
    "linearBurn|1|partial": "460267c5",
    "linearBurn|0.5|opaque": "2b3705c5",
    "linearBurn|0.5|partial": "b4ea67c5",
    "linearBurn|0.25|opaque": "7bff7fc5",
    "linearBurn|0.25|partial": "55596dc5",
}

function runOne(mode: BlendMode, opacity: number, scene: Scene): string {
    const { baseTexId, topTexId } = buildScene(scene)
    const layers: Layer[] = [
        makeLayer("base"),
        makeLayer("top", { blendMode: mode, opacity }),
    ]
    const textures = new Map([
        ["base", baseTexId],
        ["top", topTexId],
    ])
    const result = composeLayers(
        layers,
        (id) => textures.get(id),
        realCompositingGPU(),
        W, H,
    )
    const hash = hashTextureSubsample(result)
    magerie.gpu!.releaseTexture(baseTexId)
    magerie.gpu!.releaseTexture(topTexId)
    magerie.gpu!.releaseTexture(result)
    return hash
}

// #199 step 3: the same scene through the one-shot N-layer primitive
// (`magerie.gpu.compositeLayers`), bypassing the JS-side `composeLayers`
// loop. Both must match EXPECTED_HASHES byte for byte.
//
// Mapping the JS-pipeline layer stack onto the primitive:
//   - The bottom-most layer in `composeLayers` blends as Normal onto a
//     transparent base (compositing.ts L142-L155). The primitive starts from
//     a transparent base itself, so the base layer goes first with
//     blendMode=Normal, opacity=1.
//   - The top layer follows with its requested blendMode/opacity.
function runOneViaCompositeLayers(mode: BlendMode, opacity: number, scene: Scene): string {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu unavailable")
    const { baseTexId, topTexId } = buildScene(scene)

    // BLEND_MODE_MAP for the layer-applicable modes — mirrors
    // LAYER_BLEND_MODE_MAP in js/src/nodes/io/image/layers/types.ts.
    // Spelling out the map here keeps the test self-contained.
    const modeCode: Record<BlendMode, number> = {
        normal: 0, multiply: 1, screen: 2, overlay: 3, add: 4, subtract: 5,
        softLight: 7, hardLight: 8, colorDodge: 9, colorBurn: 10,
        darken: 11, lighten: 12, difference: 13, exclusion: 14,
        hue: 15, saturation: 16, color: 17, luminosity: 18,
        vividLight: 19, linearLight: 20, pinLight: 21, linearBurn: 22,
    }

    const result = gpu.compositeLayers([
        { textureId: baseTexId, opacity: 1, blendMode: 0, clippingMask: false, clipBaseIdx: -1 },
        { textureId: topTexId,  opacity, blendMode: modeCode[mode], clippingMask: false, clipBaseIdx: -1 },
    ], W, H)

    if (!result) throw new Error("compositeLayers returned empty id")
    const hash = hashTextureSubsample(result)
    gpu.releaseTexture(baseTexId)
    gpu.releaseTexture(topTexId)
    gpu.releaseTexture(result)
    return hash
}

describe("compositor blend-mode parity (#199)", () => {
    // Capture path: if EXPECTED_HASHES is empty, one summary test runs
    // every permutation and fails with the full map embedded in the
    // error message. The dev pastes the map into EXPECTED_HASHES below
    // and the per-permutation tests take over. The runner's per-test
    // detail truncation only hides 66+ separate failures; a single
    // failure with a long message survives intact.
    const haveGoldens = Object.keys(EXPECTED_HASHES).length > 0

    if (!haveGoldens) {
        test("CAPTURE: emit all 132 goldens (run once, paste into EXPECTED_HASHES)", () => {
            const lines: string[] = []
            for (const mode of BLEND_MODES) {
                for (const opacity of OPACITIES) {
                    for (const scene of SCENES) {
                        const key = `${mode}|${opacity}|${scene}`
                        const hash = runOne(mode, opacity, scene)
                        lines.push(`    "${key}": "${hash}",`)
                    }
                }
            }
            // Force-fail with the captured map in the message.
            expect(`\n${lines.join("\n")}\n`).toBe("PASTE_INTO_EXPECTED_HASHES")
        })
        return
    }

    for (const mode of BLEND_MODES) {
        for (const opacity of OPACITIES) {
            for (const scene of SCENES) {
                const key = `${mode}|${opacity}|${scene}`
                test(`${mode} @ opacity ${opacity} on ${scene} base`, () => {
                    const actual = runOne(mode, opacity, scene)
                    expect(actual).toBe(EXPECTED_HASHES[key])
                })
            }
        }
    }
})

// #199 step 3 — parity for the new one-shot N-layer primitive.
// Same 132 permutations, hashed against the same EXPECTED_HASHES locked
// down by the JS-side composeLayers path. A divergence here means the
// new GPU kernel doesn't match the per-pass blendTextures spec.
describe("compositor blend-mode parity (#199) — compositeLayers primitive", () => {
    const haveGoldens = Object.keys(EXPECTED_HASHES).length > 0
    if (!haveGoldens) return

    for (const mode of BLEND_MODES) {
        for (const opacity of OPACITIES) {
            for (const scene of SCENES) {
                const key = `${mode}|${opacity}|${scene}`
                test(`compositeLayers: ${mode} @ opacity ${opacity} on ${scene} base`, () => {
                    const actual = runOneViaCompositeLayers(mode, opacity, scene)
                    expect(actual).toBe(EXPECTED_HASHES[key])
                })
            }
        }
    }
})

// #199 step 7 — chunked dispatch for layer counts above the
// 16-layer kernel cap. The primitive splits the stack into 16-layer
// batches internally (batch 0: layers 0-15; batch K>0: previous
// accumulator + up to 15 new layers). For pixel verification we use
// a 20-layer all-Normal stack where the topmost layer's opaque colour
// dominates the output — easy to predict, easy to spot divergence.
describe("compositor blend-mode parity (#199) — chunked dispatch (>16 layers)", () => {
    test("20-layer Normal stack: topmost colour dominates", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("magerie.gpu unavailable")

        const w = 32, h = 32
        const layerCount = 20
        const layerTextures: string[] = []
        // Bottom: dark grey. Middle layers: faint translucent colours
        // (low alpha so they don't dominate). Top: pure green at full
        // opacity. The expected output at any sample point is dominated
        // by the top layer's green; intermediate layers contribute alpha
        // but the topmost solid layer overwrites RGB.
        for (let i = 0; i < layerCount; i++) {
            if (i === 0) {
                layerTextures.push(gpu.createBlankTexture(w, h, 0.1, 0.1, 0.1, 1.0))
            } else if (i === layerCount - 1) {
                layerTextures.push(gpu.createBlankTexture(w, h, 0.0, 1.0, 0.0, 1.0))
            } else {
                // Faint blue tint, very low alpha.
                layerTextures.push(gpu.createBlankTexture(w, h, 0.0, 0.0, 1.0, 0.05))
            }
        }

        const layers = layerTextures.map((textureId) => ({
            textureId, opacity: 1.0, blendMode: 0, clippingMask: false, clipBaseIdx: -1,
        }))
        const result = gpu.compositeLayers(layers, w, h)
        expect(result).not.toBe("")

        // Sample the centre — top opaque green should fully cover.
        const readback = gpu.readbackTexture(result)!
        const idx = (16 * readback.width + 16) * 4
        // R near 0, G near 255, B near 0, A near 255.
        expect(readback.data[idx + 0]).toBeLessThan(10)
        expect(readback.data[idx + 1]).toBeGreaterThan(245)
        expect(readback.data[idx + 2]).toBeLessThan(10)
        expect(readback.data[idx + 3]).toBeGreaterThan(245)

        for (const id of layerTextures) gpu.releaseTexture(id)
        gpu.releaseTexture(result)
    })

    test("32-layer stack: chunked dispatch handles two full batches", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("magerie.gpu unavailable")

        const w = 16, h = 16
        const layerCount = 32
        const layerTextures: string[] = []
        for (let i = 0; i < layerCount; i++) {
            const isTop = i === layerCount - 1
            const isBottom = i === 0
            const r = isTop ? 1.0 : (isBottom ? 0.1 : 0.0)
            const g = isTop ? 0.5 : 0.0
            const b = isTop ? 0.0 : (isBottom ? 0.1 : 0.0)
            const a = isTop || isBottom ? 1.0 : 0.03
            layerTextures.push(gpu.createBlankTexture(w, h, r, g, b, a))
        }
        const layers = layerTextures.map((textureId) => ({
            textureId, opacity: 1.0, blendMode: 0, clippingMask: false, clipBaseIdx: -1,
        }))
        const result = gpu.compositeLayers(layers, w, h)
        expect(result).not.toBe("")
        const readback = gpu.readbackTexture(result)!
        const idx = (8 * readback.width + 8) * 4
        // Top is opaque (1, 0.5, 0, 1) — should dominate.
        expect(readback.data[idx + 0]).toBeGreaterThan(245)
        expect(readback.data[idx + 1]).toBeGreaterThan(120)
        expect(readback.data[idx + 1]).toBeLessThan(140)
        expect(readback.data[idx + 2]).toBeLessThan(10)
        for (const id of layerTextures) gpu.releaseTexture(id)
        gpu.releaseTexture(result)
    })
})
