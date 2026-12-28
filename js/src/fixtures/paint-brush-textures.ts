// The Paint category's shape (tip) and grain, authored as a node graph so the
// recipe can be re-baked after a parameter tweak.
//
// Grain: a low-frequency cloud multiplied by a high-frequency tooth, then
// lifted so wet media stays mostly covered (the grain thins paint, it does not
// stencil it). BOTH noises are tileable: the native grain sampler wraps with
// fract(), so an untiled grain shows a seam every repeat.
//
// Shape: white dots on black, some sharp and some blurred, densest in the
// middle. Particles draws analytic discs, so the blur is exact at every level
// (Scatter's bitmap-stamp mips went blocky). The brush reads the red channel
// as the alpha mask, so white-on-black is the contract.
//
// `./make-fixture.sh bake-paint-brush-textures` writes the two PNGs under
// assets/mine/; `./make-fixture.sh paint-brush-textures` writes the .mage.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export const PAINT_GRAIN_PATH = "assets/mine/grains/paint_cloud.png"
export const PAINT_SHAPE_PATH = "assets/mine/shapes/paint_spray.png"

/** Matches the shipped 1024² grains. */
const SIZE = 1024

export function buildPaintBrushTextures(): DocumentGraph {
    const g = new FixtureBuilder()

    const cloud = g.addNode({
        type: "noise",
        x: 100,
        y: 100,
        label: "Cloud",
        params: {
            type: "perlin",
            scale: 3,
            octaves: 4,
            persistence: 0.55,
            seed: 11,
            tile: true,
            width: SIZE,
            height: SIZE,
        },
    })

    const tooth = g.addNode({
        type: "noise",
        x: 100,
        y: 360,
        label: "Tooth",
        // Perlin is smooth by construction, so cell size sets the softness: 320
        // on 1024 is a ~3 px cell and reads crisp (90 read blurry). Judge on
        // the exported PNG at 1:1; board previews are downsampled.
        params: {
            type: "perlin",
            scale: 320,
            octaves: 1,
            persistence: 0.5,
            seed: 23,
            tile: true,
            width: SIZE,
            height: SIZE,
        },
    })

    // Darkens the cloud before the tooth multiplies in, so it reads as
    // billowing patches rather than an even haze.
    const cloudLevels = g.addNode({
        type: "levels",
        x: 300,
        y: 100,
        label: "Cloud Contrast",
        params: { inputBlack: 0, inputWhite: 0.68, gamma: 1.31 },
    })

    // Half opacity: the tooth modulates the cloud rather than gating it.
    const grainMul = g.addNode({
        type: "blend",
        x: 460,
        y: 230,
        label: "Cloud x Tooth",
        params: { mode: "multiply", opacity: 0.5 },
    })

    // A mostly-covered canvas with pores, not a stencil.
    const grainLevels = g.addNode({
        type: "levels",
        x: 800,
        y: 230,
        label: "Lift",
        params: { inputBlack: 0.05, inputWhite: 0.88, gamma: 0.8 },
    })

    const grainExport = g.addNode({
        type: "export",
        x: 1140,
        y: 230,
        label: "Grain PNG",
        params: { format: "png", quality: 100, filePath: PAINT_GRAIN_PATH },
    })

    g.connect(cloud, "out-image", cloudLevels, "in-image")
    g.connect(cloudLevels, "out-image", grainMul, "in-a")
    g.connect(tooth, "out-image", grainMul, "in-b")
    g.connect(grainMul, "out-image", grainLevels, "in-image")
    g.connect(grainLevels, "out-image", grainExport, "in-image")

    // Radial layout: densest in the centre, thinning to the rim.
    const spray = g.addNode({
        type: "particles",
        x: 100,
        y: 760,
        label: "Spray",
        params: {
            shape: "disc",
            // 1600 / falloff 0.35 saturated the core into a solid blob.
            count: 900,
            distribution: "radial",
            spread: 0.92,
            falloff: 0.15,
            seed: 3,
            sizeMin: 0.002,
            sizeMax: 0.02,
            softnessMin: 0,
            softnessMax: 0.85,
            opacityMin: 0.5,
            opacityMax: 1,
            blendMode: "over",
            color: "#ffffff",
            bgColor: "#000000ff",
            width: SIZE,
            height: SIZE,
        },
    })

    const shapeExport = g.addNode({
        type: "export",
        x: 460,
        y: 760,
        label: "Shape PNG",
        params: { format: "png", quality: 100, filePath: PAINT_SHAPE_PATH },
    })

    g.connect(spray, "out-image", shapeExport, "in-image")

    return g.build()
}

export const paintBrushTexturesSpec: FixtureSpec = {
    name: "Paint Brush Textures",
    description: "Paint category tip + grain: tileable cloud x tooth grain, and a sharp + soft dot spray shape, each ending in an Export node",
    outputPath: "fixtures/paint-brush-textures.mage",
    build: buildPaintBrushTextures,
}
