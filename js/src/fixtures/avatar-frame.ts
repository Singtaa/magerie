// A game-UI asset: a beveled gold ring lit as metal, cut to its silhouette,
// with a soft drop shadow, transparent elsewhere. The Bevel takes the SDF's
// analytic distance, so height and normal are seed-noise-free with no NormalMap
// in the chain; Material Preview -> Alpha Merge -> Drop Shadow make the
// transparent, shadowed result.
//
// Tuning (by exportTexture and eye):
//   - Ring thickness 0.15 (~150 px on 1024) with bevel distance 40: a fat round
//     bevel whose two edge ramps don't collide.
//   - Dark bronze at the plateau (height 1) reads as the shaded inner face,
//     bright gold at the foot (height 0) catches the light.
//   - Ambient 0.25 keeps the shadowed inner face reading as gold.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildAvatarFrame(): DocumentGraph {
    const g = new FixtureBuilder()

    // out-image's luma becomes the alpha later.
    const ring = g.addNode({
        type: "sdfShape",
        x: 100, y: 320,
        label: "Frame Ring",
        params: {
            shape: "ring",
            angle: 360,       // full annulus (< 360 = an open arc sector)
            thickness: 0.15,
            size: 0.78,
            rotation: 0,
            offsetX: 0, offsetY: 0,
            fillColor: "#ffffff",
            edgeColor: "#ffffff",
            backgroundColor: "#000000",
            transparentBackground: false,
            edgeBand: 0,
            width: 1024, height: 1024,
        },
    })

    const bevel = g.addNode({
        type: "bevel",
        x: 460, y: 320,
        label: "Frame Bevel",
        params: {
            distance: 40,
            threshold: 0.5,
            normalIntensity: 0.2,
            smoothing: 0,
        },
    })

    const gold = g.addNode({
        type: "gradientMap",
        x: 820, y: 120,
        label: "Gold Ramp",
        params: {
            colors: [
                { position: 0.0,  color: "#fff6cf" },
                { position: 0.4,  color: "#f4d264" },
                { position: 0.75, color: "#dca83f" },
                { position: 1.0,  color: "#b0842f" },
            ],
        },
    })

    // Also the roughness map.
    const scratches = g.addNode({
        type: "noise",
        x: 100, y: 680,
        label: "Scratches",
        params: {
            type: "perlin",
            scale: 150,
            scaleY: 150,
            seed: 11,
            octaves: 2,
            persistence: 0.45,
        },
    })

    const albedoScratched = g.addNode({
        type: "blend",
        x: 1180, y: 120,
        label: "Scratched Gold",
        params: { mode: "softLight", opacity: 0.06 },
    })

    // Convex curvature: rim glints on the raised edges.
    const curv = g.addNode({
        type: "curvature",
        x: 820, y: 400,
        label: "Edge Glints",
        params: { mode: "convex", intensity: 1.5 },
    })

    const albedo = g.addNode({
        type: "blend",
        x: 1540, y: 200,
        label: "Albedo",
        params: { mode: "screen", opacity: 0.5 },
    })

    const material = g.addNode({
        type: "material",
        x: 1900, y: 320,
        label: "Gold Metal",
        params: { metallic: 1, roughness: 0.35 },
    })

    const light = g.addNode({
        type: "materialPreview",
        x: 2260, y: 320, width: 220, height: 220,
        label: "Lit",
        params: { lightAngle: 120, lightElevation: 40, ambient: 0.25 },
    })

    const merged = g.addNode({
        type: "alphaMerge",
        x: 2620, y: 320,
        label: "Cut Out",
        params: { alphaChannel: "luma" },
    })

    const shadow = g.addNode({
        type: "dropShadow",
        x: 2980, y: 320,
        label: "Framed Avatar",
        params: { offsetX: 8, offsetY: 10, blur: 14, color: "#000000", opacity: 0.6, shadowOnly: false },
    })

    g.connect(ring, "out-distance", bevel, "in-distance")
    g.connect(bevel, "out-image", gold, "in-image")
    g.connect(bevel, "out-image", curv, "in-image")
    g.connect(gold, "out-image", albedoScratched, "in-a")
    g.connect(scratches, "out-image", albedoScratched, "in-b")
    g.connect(albedoScratched, "out-image", albedo, "in-a")
    g.connect(curv, "out-image", albedo, "in-b")
    g.connect(albedo, "out-image", material, "in-albedo")
    g.connect(bevel, "out-normal", material, "in-normal")
    g.connect(scratches, "out-image", material, "in-roughness")
    g.connect(material, "out-material", light, "in-material")
    g.connect(light, "out-image", merged, "in-rgb")
    g.connect(ring, "out-image", merged, "in-alpha")
    g.connect(merged, "out-image", shadow, "in-image")

    return g.build()
}

export const avatarFrameSpec: FixtureSpec = {
    name: "Avatar Frame",
    description: "The #427 dogfood demo: SDF ring -> Bevel (distance gold path, Normal -> Material) -> gold albedo -> Material Preview -> Alpha Merge -> Drop Shadow. A transparent, shadowed, lit-gold game-UI frame; no NormalMap in the chain.",
    outputPath: "fixtures/avatar-frame.mage",
    build: buildAvatarFrame,
}
