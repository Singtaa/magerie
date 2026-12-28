// #580 - the material lit shader must sRGB-decode albedo before lighting.
//
// The shader gamma-ENCODES its output (pow(color, 1/2.2)), which only makes
// sense if the lighting maths ran in linear space. The matching decode on the
// albedo input was missing, so authored sRGB hex was fed straight into the
// lighting and then lifted a second time: a gold ramp measuring chroma 0.66 as
// authored rendered at chroma 0.23, and every material in the app came out
// milky.
//
// Roughness and metallic are DATA channels, not colour, and must stay linear -
// the second test pins that they were not "fixed" along with the albedo.

import { describe, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable, type ImageHandle } from "../src/pipeline"
import {
    renderLitPreview,
    DEFAULT_LIGHT_ANGLE,
    DEFAULT_LIGHT_ELEVATION,
    LIGHT_STRENGTH,
    AMBIENT,
} from "../src/nodes/material/litPreview"

declare const magerie: {
    gpu?: unknown
}

function handle(textureId: string, width = 4, height = 4): ImageHandle {
    return { id: `h-${textureId}`, width, height, refCount: 1, textureId, isGPU: true }
}

/** The shader's model, recomputed here from its own exported constants so an
 *  intentional lighting change shows up as a deliberate edit rather than a
 *  mystery failure. Inputs are sRGB 0-1; the return is sRGB 0-255. */
function expectedLitColor(
    albedoSrgb: [number, number, number],
    roughness: number,
    metallic: number,
    elevation: number = DEFAULT_LIGHT_ELEVATION,
    strength: number = LIGHT_STRENGTH,
    ambient: number = AMBIENT,
): [number, number, number] {
    const cosE = Math.cos(elevation)
    const L: [number, number, number] = [
        Math.cos(DEFAULT_LIGHT_ANGLE) * cosE,
        Math.sin(DEFAULT_LIGHT_ANGLE) * cosE,
        Math.sin(elevation),
    ]
    // Unconnected normal -> the 1x1 (0.5, 0.5, 1.0) default -> flat (0, 0, 1).
    const N: [number, number, number] = [0, 0, 1]
    const V: [number, number, number] = [0, 0, 1]
    const hRaw: [number, number, number] = [L[0] + V[0], L[1] + V[1], L[2] + V[2]]
    const hLen = Math.hypot(...hRaw)
    const H = hRaw.map(v => v / hLen) as [number, number, number]

    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const NdotL = Math.max(dot(N, L), 0)
    const NdotH = Math.max(dot(N, H), 0)

    const r = Math.min(Math.max(roughness, 0.04), 1)
    // Toksvig widening is a no-op on a flat 1x1 normal (navgLen === 1).
    const shininess = Math.min(Math.pow(2, 10 * (1 - r) + 1), 512)
    const spec = Math.pow(NdotH, shininess) * ((shininess + 8) / 8)

    // THE POINT OF THIS TEST: albedo is sRGB and must be decoded before use.
    const lin = albedoSrgb.map(c => Math.pow(c, 2.2)) as [number, number, number]

    const out: number[] = []
    for (let i = 0; i < 3; i++) {
        const diffuseColor = lin[i] * (1 - metallic)
        const specColor = 0.04 * (1 - metallic) + lin[i] * metallic
        let c =
            diffuseColor * (NdotL * strength + ambient) +
            specColor * spec * NdotL * strength +
            ambient * lin[i] * metallic
        const K = 0.8
        if (c > K) c = K + (1 - K) * (1 - Math.exp(-(c - K) / (1 - K)))
        c = Math.pow(Math.min(Math.max(c, 0), 1), 1 / 2.2)
        out.push(c * 255)
    }
    return out as unknown as [number, number, number]
}

const chroma = (c: [number, number, number]) => 1 - Math.min(...c) / Math.max(...c, 1e-6)

describe("material albedo colour space (#580)", () => {
    test("a saturated dielectric renders at its linear-space value, not its sRGB one", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // #cc6633: strongly saturated so the decode is unmissable. Flat normal,
        // roughness 0.5, metallic 0 all come from renderLitPreview's defaults.
        const srgb: [number, number, number] = [0.8, 0.4, 0.2]
        const albedoId = gpu.createBlankTexture(4, 4, srgb[0], srgb[1], srgb[2], 1.0)
        const result = renderLitPreview(
            gpu, handle(albedoId), undefined, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION,
        )
        try {
            expect("textureId" in result).toBe(true)
            if (!("textureId" in result)) return
            const rb = gpu.readbackTexture(result.textureId)!
            const got: [number, number, number] = [rb.data[0], rb.data[1], rb.data[2]]
            const want = expectedLitColor(srgb, 0.5, 0)

            for (let i = 0; i < 3; i++) {
                expect(Math.abs(got[i] - want[i])).toBeLessThan(4)
            }

            // Guard the derivation itself: skipping the decode lands ~60 levels
            // brighter in blue and collapses the chroma, which is exactly the
            // regression. If the two predictions ever converge, this test has
            // stopped discriminating and the tolerance above is meaningless.
            const undecoded = expectedLitColor(
                srgb.map(c => Math.pow(c, 1 / 2.2)) as [number, number, number], 0.5, 0,
            )
            expect(undecoded[2] - want[2]).toBeGreaterThan(40)
            expect(chroma(want)).toBeGreaterThan(chroma(undecoded) + 0.2)
            gpu.releaseTexture(result.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
        }
    })

    test("roughness and metallic stay linear - only albedo is decoded", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // Neutral grey albedo so any channel difference can only come from the
        // roughness/metallic handling, not from the colour decode. The light is
        // straight on (elevation pi/2) so the specular lobe actually lands on
        // the flat normal - at the default 45 degrees the lobe is ~1e-11 at
        // BOTH roughness values and the comparison below cannot discriminate.
        // Strength 0.15 keeps the tight lobe off the tonemap ceiling.
        const ELEV = Math.PI / 2
        const STRENGTH = 0.15
        const albedoId = gpu.createBlankTexture(4, 4, 0.5, 0.5, 0.5, 1.0)
        const roughId = gpu.createBlankTexture(1, 1, 0.25, 0.25, 0.25, 1.0)
        const metalId = gpu.createBlankTexture(1, 1, 0.0, 0.0, 0.0, 1.0)
        const result = renderLitPreview(
            gpu, handle(albedoId), undefined, DEFAULT_LIGHT_ANGLE, ELEV,
            handle(roughId, 1, 1), handle(metalId, 1, 1), STRENGTH,
        )
        try {
            expect("textureId" in result).toBe(true)
            if (!("textureId" in result)) return
            const rb = gpu.readbackTexture(result.textureId)!
            // Predicted with roughness consumed AS-IS (0.25). If a decode were
            // ever applied to it, the effective roughness would drop to 0.25^2.2
            // = 0.047, the lobe would tighten to the 512 cap, and the value
            // would miss this window badly.
            const want = expectedLitColor([0.5, 0.5, 0.5], 0.25, 0, ELEV, STRENGTH)
            expect(Math.abs(rb.data[0] - want[0])).toBeLessThan(4)

            const ifDecoded = expectedLitColor([0.5, 0.5, 0.5], Math.pow(0.25, 2.2), 0, ELEV, STRENGTH)
            expect(Math.abs(ifDecoded[0] - want[0])).toBeGreaterThan(6)
            gpu.releaseTexture(result.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metalId)
        }
    })
})

// #586: the four channels added to reach SD's PBR set
//
// Each has a specific job and a specific place in the lighting maths. The
// tests below pin the SEMANTICS, not just that the port exists - a channel
// wired to the wrong term looks plausible and is wrong.

describe("material PBR channels (#586)", () => {
    const lit = (
        gpu: ReturnType<typeof createGPUContext>,
        albedoId: string,
        extras: Parameters<typeof renderLitPreview>[9],
    ) => renderLitPreview(
        gpu!, handle(albedoId), undefined, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION,
        undefined, undefined, LIGHT_STRENGTH, AMBIENT, extras,
    )

    test("AO darkens the ambient term only, never the key light", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const albedoId = gpu.createBlankTexture(4, 4, 0.7, 0.7, 0.7, 1.0)
        const aoBlack = gpu.createBlankTexture(1, 1, 0, 0, 0, 1)
        try {
            const open = lit(gpu, albedoId, undefined)
            const occluded = lit(gpu, albedoId, { ao: handle(aoBlack, 1, 1) })
            expect("textureId" in open && "textureId" in occluded).toBe(true)
            if (!("textureId" in open) || !("textureId" in occluded)) return
            const a = gpu.readbackTexture(open.textureId)!.data[0]
            const b = gpu.readbackTexture(occluded.textureId)!.data[0]

            // Fully occluded is darker...
            expect(b).toBeLessThan(a)
            // ...but NOT black: the key light still reaches it. AO multiplying
            // NdotL instead of the ambient term would floor this near zero,
            // which is the classic "every crevice is a hole" mistake.
            const lin = Math.pow(0.7, 2.2)
            const keyOnly = Math.pow(lin * Math.sin(DEFAULT_LIGHT_ELEVATION) * LIGHT_STRENGTH, 1 / 2.2) * 255
            expect(Math.abs(b - keyOnly)).toBeLessThan(6)
            gpu.releaseTexture(open.textureId)
            gpu.releaseTexture(occluded.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(aoBlack)
        }
    })

    test("emissive adds light to an unlit surface and is sRGB-decoded like albedo", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // Black albedo + zero ambient. Not fully black even so: a dielectric
        // keeps its fixed 4% specular, which lands ~13/255 through the encode.
        // Emissive has to clear that floor by a wide margin to be doing work.
        const albedoId = gpu.createBlankTexture(4, 4, 0, 0, 0, 1.0)
        const emitId = gpu.createBlankTexture(1, 1, 0.6, 0.2, 0.2, 1)
        try {
            const dark = renderLitPreview(gpu, handle(albedoId), undefined,
                DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, undefined, undefined, 1, 0)
            const glowing = renderLitPreview(gpu, handle(albedoId), undefined,
                DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, undefined, undefined, 1, 0,
                { emissive: handle(emitId, 1, 1) })
            expect("textureId" in dark && "textureId" in glowing).toBe(true)
            if (!("textureId" in dark) || !("textureId" in glowing)) return
            const darkR = gpu.readbackTexture(dark.textureId)!.data[0]
            expect(darkR).toBeLessThan(20)

            const g = gpu.readbackTexture(glowing.textureId)!.data
            expect(g[0]).toBeGreaterThan(darkR + 100)
            // Decoded, not passed through raw: 0.6 sRGB -> 0.6^2.2 linear, then
            // the closing encode returns it. Round-trip lands back at 0.6.
            expect(Math.abs(g[0] - 0.6 * 255)).toBeLessThan(5)
            // ...and it stays coloured rather than washing to grey.
            expect(g[0]).toBeGreaterThan(g[1] + 40)
            gpu.releaseTexture(dark.textureId)
            gpu.releaseTexture(glowing.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(emitId)
        }
    })

    test("opacity drives alpha without changing the underlying colour", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const albedoId = gpu.createBlankTexture(4, 4, 0.5, 0.5, 0.5, 1.0)
        const halfId = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1)
        try {
            const solid = lit(gpu, albedoId, undefined)
            const half = lit(gpu, albedoId, { opacity: handle(halfId, 1, 1) })
            expect("textureId" in solid && "textureId" in half).toBe(true)
            if (!("textureId" in solid) || !("textureId" in half)) return
            const s = gpu.readbackTexture(solid.textureId)!.data
            const h = gpu.readbackTexture(half.textureId)!.data
            expect(s[3]).toBe(255)
            expect(Math.abs(h[3] - 128)).toBeLessThan(3)

            // Opacity is a transparency control, not a brightness dimmer - the
            // material's own colour is unchanged. In PREMULTIPLIED storage that
            // means the straight colour matches while the stored bytes scale
            // with alpha.
            //
            // This test used to assert the stored RGB was untouched, which
            // reads as the same claim but is the opposite in premultiplied
            // space: it enshrined the bug where a 50%-opacity material
            // composited at ~93% of its solid brightness (2026-08-22 review).
            const straight = (px: Uint8Array | number[]) => (px[0] / (px[3] || 1)) * 255
            expect(Math.abs(straight(h) - straight(s))).toBeLessThan(3)
            // ...and the stored bytes really did scale, so the check above is
            // not passing because nothing happened.
            expect(Math.abs(h[0] - s[0] * 0.5)).toBeLessThan(3)

            gpu.releaseTexture(solid.textureId)
            gpu.releaseTexture(half.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(halfId)
        }
    })

    test("the Material node bundles all eight channels and height rides through unshaded", async () => {
        const { materialNode } = await import("../src/nodes/material/definition")
        expect(materialNode.ports.inputs.map(p => p.id)).toContain("in-height")
        // Height has no scalar fallback by design - a flat height does nothing -
        // so it must not appear in the defaults.
        const defaults = materialNode.getDefaultParams() as Record<string, unknown>
        expect(defaults.ao).toBe(1)
        expect(defaults.opacity).toBe(1)
        expect("height" in defaults).toBe(false)
        // No glow until a colour or a map gives one.
        expect(defaults.emissive).toBe("#00000000")
    })
})

// Premultiplied output invariant (review round, 2026-08-22)
//
// The lit preview declares a real `image` output port, so its texture flows
// into filters, compositing and export - all of which blend PREMULTIPLIED
// (MetalRenderer's textured draw is sourceRGB = One, destRGB = OneMinusSrcAlpha).
//
// #586 multiplied the new opacity channel into the output ALPHA and left RGB
// at full brightness, so a 50%-opacity material composited at ~93% of its
// solid brightness. The same shape reaches RGB where alpha is zero through the
// specular floor (0.04 for a dielectric) and the emissive term, neither of
// which carried the albedo's alpha.
//
// ApplySharpen already enforces this invariant in its own kernel; these pin it
// for the material shader.

describe("lit preview writes valid premultiplied output", () => {
    const litOf = (
        gpu: NonNullable<ReturnType<typeof createGPUContext>>,
        albedoId: string,
        extras?: Parameters<typeof renderLitPreview>[9],
    ) => renderLitPreview(
        gpu, handle(albedoId), undefined, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION,
        undefined, undefined, LIGHT_STRENGTH, AMBIENT, extras,
    )

    test("opacity scales RGB as well as alpha", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const albedoId = gpu.createBlankTexture(4, 4, 0.8, 0.8, 0.8, 1.0)
        const halfOpacity = gpu.createBlankTexture(1, 1, 0.5, 0.5, 0.5, 1)
        try {
            const solid = litOf(gpu, albedoId)
            const faded = litOf(gpu, albedoId, { opacity: handle(halfOpacity, 1, 1) })
            if (!("textureId" in solid) || !("textureId" in faded)) throw new Error("solid or faded did not render")
            const s = gpu.readbackTexture(solid.textureId)!.data
            const f = gpu.readbackTexture(faded.textureId)!.data

            // Liveness: the solid case is a real lit surface, not black, so the
            // ratio below is measuring something.
            expect(s[0]).toBeGreaterThan(60)
            expect(s[3]).toBe(255)

            // Alpha halves...
            expect(Math.abs(f[3] - 128)).toBeLessThanOrEqual(2)
            // ...and so does RGB. Leaving RGB alone is what made a 50%-opacity
            // material paint at ~93% brightness over black.
            expect(Math.abs(f[0] - s[0] * 0.5)).toBeLessThanOrEqual(3)
            // The invariant itself: premultiplied RGB can never exceed alpha.
            for (let i = 0; i < 3; i++) expect(f[i]).toBeLessThanOrEqual(f[3] + 1)

            gpu.releaseTexture(solid.textureId)
            gpu.releaseTexture(faded.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(halfOpacity)
        }
    })

    test("a fully transparent albedo stays transparent even with emissive on", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // alpha 0 -> premultiplied RGB is 0 too. The specular floor and the
        // emissive term used to paint here anyway, so a transparent background
        // glowed over whatever sat behind it.
        const clearId = gpu.createBlankTexture(4, 4, 1.0, 1.0, 1.0, 0.0)
        const emitId = gpu.createBlankTexture(1, 1, 0.9, 0.9, 0.9, 1)
        const opaqueId = gpu.createBlankTexture(4, 4, 1.0, 1.0, 1.0, 1.0)
        try {
            const clear = litOf(gpu, clearId, { emissive: handle(emitId, 1, 1) })
            const opaque = litOf(gpu, opaqueId, { emissive: handle(emitId, 1, 1) })
            if (!("textureId" in clear) || !("textureId" in opaque)) throw new Error("clear or opaque did not render")
            const c = gpu.readbackTexture(clear.textureId)!.data
            const o = gpu.readbackTexture(opaque.textureId)!.data

            // Liveness gate: emissive really is on, so "clear is black" is not
            // passing because the emissive input was ignored.
            expect(o[0]).toBeGreaterThan(150)
            expect(o[3]).toBe(255)

            expect(c[3]).toBe(0)
            for (let i = 0; i < 3; i++) expect(c[i]).toBeLessThanOrEqual(1)

            gpu.releaseTexture(clear.textureId)
            gpu.releaseTexture(opaque.textureId)
        } finally {
            gpu.releaseTexture(clearId)
            gpu.releaseTexture(emitId)
            gpu.releaseTexture(opaqueId)
        }
    })
})
