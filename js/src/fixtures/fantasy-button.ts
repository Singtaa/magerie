// A single ornate button as a PROCEDURAL MATERIAL. The UI version
// (examples/rendering/fantasy-buttons.tsx) paints its gloss on as a fixed
// strip, which cannot move with the light, follow the bevel, or stop where the
// polish stops. Here gloss is a roughness map and the lit preview makes the
// highlight. Rust pushes roughness up and metallic down locally, which is what
// reads as corrosion rather than brown paint (measured: roughness 169 over rust
// vs 91 clean, metallic 84 vs 252).
//
// Tuning dials, most-used first:
//   - HistogramScan "Rust Coverage" position: 0.5 heavy, 0.75 light.
//   - Levels "Recess Depth" outputWhite: 0.3 shallow, 0.8 carved.
//   - Bevel "Frame Dome" distance: keep it above the band width.
//   - GradientMap "Polish Ramp": darker = glossier.
//   - Levels "METALLIC" outputWhite: metal vs lacquer.
import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

const RES = 1024

export function buildFantasyButton(): DocumentGraph {
    const g = new FixtureBuilder()

    // The face is the recessed plaque inside the plate.
    const plate = g.addNode({
        type: "sdfShape",
        x: 80, y: 60,
        label: "Plate Silhouette",
        params: {
            shape: "roundedBox",
            size: 1.0,
            shapeWidth: 0.95,
            shapeHeight: 0.42,
            cornerRadius: 0.10,
            fillColor: "#ffffff",
            edgeColor: "#ffffff",
            backgroundColor: "#000000ff",
            edgeBand: 0,
            width: RES, height: RES,
        },
    })

    const face = g.addNode({
        type: "sdfShape",
        x: 80, y: 420,
        label: "Face Silhouette",
        params: {
            shape: "roundedBox",
            size: 1.0,
            shapeWidth: 0.72,
            shapeHeight: 0.22,
            cornerRadius: 0.05,
            fillColor: "#ffffff",
            edgeColor: "#ffffff",
            backgroundColor: "#000000ff",
            edgeBand: 0,
            width: RES, height: RES,
        },
    })

    // Subtracting the smaller bevel from the bigger carves the recess. The outer
    // distance must EXCEED the band width, or the band plateaus at h = 1 and
    // reads as a flat lip (at d = 62 it crests at 243 and falls to the 115 face
    // floor: no plateau).
    const plateBevel = g.addNode({
        type: "bevel",
        x: 480, y: 60,
        label: "Frame Dome",
        params: { distance: 62, threshold: 0.5, profile: "rounded", smoothing: 0.15 },
    })

    const faceBevel = g.addNode({
        type: "bevel",
        x: 480, y: 420,
        label: "Face Dome",
        params: { distance: 44, threshold: 0.5, profile: "rounded", smoothing: 0.1 },
    })

    const faceDepth = g.addNode({
        type: "levels",
        x: 840, y: 420,
        label: "Recess Depth",
        params: { inputBlack: 0, inputWhite: 1, gamma: 1, outputBlack: 0, outputWhite: 0.55 },
    })

    const heightRaw = g.addNode({
        type: "channelMath",
        x: 1200, y: 200,
        label: "Carve Recess",
        params: { operation: "subtract", channels: "rgb" },
    })

    // A 2px blur takes the stair off the SDF seam without rounding the bevel.
    const height = g.addNode({
        type: "blur",
        x: 1560, y: 200,
        label: "HEIGHT",
        params: { radius: 2, quality: "high" },
    })

    const rustBlobs = g.addNode({
        type: "noise",
        x: 80, y: 820,
        label: "Rust Blobs",
        params: { type: "perlin", scale: 9, seed: 11, octaves: 5, persistence: 0.62 },
    })

    const rustFine = g.addNode({
        type: "noise",
        x: 80, y: 1120,
        label: "Warp Source",
        params: { type: "perlin", scale: 44, seed: 4, octaves: 3, persistence: 0.5 },
    })

    // Displacing the blobs by finer noise before the threshold tears the edge;
    // thresholded raw noise reads as camouflage, not corrosion.
    const rustWarp = g.addNode({
        type: "warp",
        x: 480, y: 900,
        label: "Torn Edges",
        params: { strength: 40 },
    })

    // fBm lands in a narrow band (0.33-0.68 here), so a raw threshold is
    // meaningless: 0.66 gave 0.1% cover, 0.56 gave 23%. Normalized, the coverage
    // dial means what it says.
    const rustNorm = g.addNode({
        type: "autoLevels",
        x: 840, y: 900,
        label: "Normalize",
        params: { mode: "luminance" },
    })

    const rustScan = g.addNode({
        type: "histogramScan",
        x: 1200, y: 900,
        label: "Rust Coverage",
        params: { position: 0.62, contrast: 0.78 },
    })

    // Where water sits: the bevel crown and the crevice at the face seam.
    const curv = g.addNode({
        type: "curvature",
        x: 1920, y: 620,
        label: "Edge Wear",
        params: { intensity: 1.4, mode: "both" },
    })

    const curvLevels = g.addNode({
        type: "levels",
        x: 2280, y: 620,
        label: "Isolate Edges",
        params: { inputBlack: 0.5, inputWhite: 0.85, gamma: 1, outputBlack: 0, outputWhite: 1 },
    })

    const rustMask = g.addNode({
        type: "blend",
        x: 2640, y: 780,
        label: "Pool In Crevices",
        params: { mode: "screen", opacity: 0.42 },
    })

    const rust = g.addNode({
        type: "blend",
        x: 3000, y: 780,
        label: "RUST",
        params: { mode: "multiply", opacity: 1 },
    })

    const goldRamp = g.addNode({
        type: "gradientMap",
        x: 1920, y: 60,
        label: "Gold Ramp",
        params: {
            colors: [
                { position: 0.00, color: "#0b0906" },  // off-plate / deep shadow
                { position: 0.20, color: "#4a3617" },  // outer bevel shadow
                { position: 0.40, color: "#3a2a13" },  // recessed face floor
                { position: 0.50, color: "#8a6a2a" },  // face-to-band rise
                { position: 0.64, color: "#d8ab4a" },  // band body
                { position: 0.80, color: "#f5da8e" },  // band crown
                { position: 1.00, color: "#ffeeb0" },  // polished apex
            ],
        },
    })

    const rustRamp = g.addNode({
        type: "gradientMap",
        x: 1560, y: 1080,
        label: "Rust Ramp",
        params: {
            colors: [
                { position: 0.00, color: "#1d0d05" },
                { position: 0.30, color: "#3f1d0a" },
                { position: 0.55, color: "#6d3210" },
                { position: 0.78, color: "#8f4718" },
                { position: 1.00, color: "#a85f26" },
            ],
        },
    })

    const rustLayer = g.addNode({
        type: "mask",
        x: 3360, y: 900,
        label: "Rust Layer",
        params: { invert: false },
    })

    const albedo = g.addNode({
        type: "blend",
        x: 3720, y: 200,
        label: "ALBEDO",
        params: { mode: "normal", opacity: 0.9 },
    })

    // Polished where the metal is proud, semi-matte in the recess so an engraved
    // label stays readable, rough at the shadow edge.
    const polishRamp = g.addNode({
        type: "gradientMap",
        x: 1920, y: 1080,
        label: "Polish Ramp",
        params: {
            colors: [
                { position: 0.00, color: "#a8a8a8" },  // rough outer edge
                { position: 0.40, color: "#8a8a8a" },  // face: semi-matte
                { position: 0.55, color: "#565656" },
                { position: 0.72, color: "#474747" },  // band: polished
                { position: 1.00, color: "#2b2b2b" },  // crown: mirror
            ],
        },
    })

    const microGrain = g.addNode({
        type: "noise",
        x: 1920, y: 1440,
        label: "Micro Grain",
        params: { type: "perlin", scale: 90, seed: 23, octaves: 2, persistence: 0.5 },
    })

    // Perfectly uniform roughness reads as plastic.
    const roughGrain = g.addNode({
        type: "blend",
        x: 2640, y: 1200,
        label: "Break Up Polish",
        params: { mode: "overlay", opacity: 0.22 },
    })

    const roughness = g.addNode({
        type: "blend",
        x: 3360, y: 1260,
        label: "ROUGHNESS",
        params: { mode: "screen", opacity: 0.85 },
    })

    const metalRaw = g.addNode({
        type: "invert",
        x: 3360, y: 1620,
        label: "De-metal The Rust",
        params: {},
    })

    const metalMasked = g.addNode({
        type: "blend",
        x: 3720, y: 1620,
        label: "Clear Background",
        params: { mode: "multiply", opacity: 1 },
    })

    // Metalness 1.0 reads near-black here: metals have no diffuse, and the
    // preview has one light and no environment. 0.82 keeps a little diffuse
    // gold. Raise it to 1.0 when the preview grows an IBL.
    const metallic = g.addNode({
        type: "levels",
        x: 4080, y: 1620,
        label: "METALLIC",
        params: { inputBlack: 0, inputWhite: 1, gamma: 1, outputBlack: 0, outputWhite: 0.82 },
    })

    // smoothRadius 9, not 4: HEIGHT is 8-bit (ChannelMath collapses Bevel's 16F,
    // #574), and a tight window turns the steps into contour rings.
    const baseNormal = g.addNode({
        type: "normalMap",
        x: 1920, y: 300,
        label: "Base Normal",
        params: { strength: 2.2, flipY: false, smoothRadius: 9 },
    })

    const pitNoise = g.addNode({
        type: "noise",
        x: 2640, y: 1620,
        label: "Pitting",
        params: { type: "perlin", scale: 140, seed: 31, octaves: 3, persistence: 0.6 },
    })

    const pitMasked = g.addNode({
        type: "blend",
        x: 3000, y: 1440,
        label: "Pit Where Rusted",
        params: { mode: "multiply", opacity: 1 },
    })

    const detailNormal = g.addNode({
        type: "normalMap",
        x: 3360, y: 1440,
        label: "Pit Normal",
        params: { strength: 0.9, flipY: false, smoothRadius: 2 },
    })

    const normal = g.addNode({
        type: "normalCombine",
        x: 3720, y: 620,
        label: "NORMAL",
        params: { weight: 0.55 },
    })

    // AO scales the AMBIENT term only, so it deepens the tray and the face seam
    // without touching the key light on the frame.
    const ao = g.addNode({
        type: "ambientOcclusion",
        x: 1920, y: 1800,
        label: "AO",
        params: { radius: 26, intensity: 0.85, samples: 16 },
    })

    const material = g.addNode({
        type: "material",
        x: 4120, y: 620,
        label: "Fantasy Button",
        params: { roughness: 0.35, metallic: 0.82 },
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 4480, y: 620,
        label: "Preview",
    })

    // Both bevels take the analytic distance, not the raster mask: an exact
    // profile instead of a JFA-quantised one.
    g.connect(plate, "out-image", plateBevel, "in-image")
    g.connect(plate, "out-distance", plateBevel, "in-distance")
    g.connect(face, "out-image", faceBevel, "in-image")
    g.connect(face, "out-distance", faceBevel, "in-distance")
    g.connect(faceBevel, "out-image", faceDepth, "in-image")
    g.connect(plateBevel, "out-image", heightRaw, "in-a")
    g.connect(faceDepth, "out-image", heightRaw, "in-b")
    g.connect(heightRaw, "out-image", height, "in-image")

    g.connect(rustBlobs, "out-image", rustWarp, "in-image")
    g.connect(rustFine, "out-image", rustWarp, "in-displacement")
    g.connect(rustWarp, "out-image", rustNorm, "in-image")
    g.connect(rustNorm, "out-image", rustScan, "in-image")
    g.connect(height, "out-image", curv, "in-image")
    g.connect(curv, "out-image", curvLevels, "in-image")
    g.connect(rustScan, "out-image", rustMask, "in-a")
    g.connect(curvLevels, "out-image", rustMask, "in-b")
    g.connect(rustMask, "out-image", rust, "in-a")
    g.connect(plate, "out-image", rust, "in-b")

    g.connect(height, "out-image", goldRamp, "in-image")
    g.connect(rustWarp, "out-image", rustRamp, "in-image")
    g.connect(rustRamp, "out-image", rustLayer, "in-image")
    g.connect(rust, "out-image", rustLayer, "in-mask")
    g.connect(goldRamp, "out-image", albedo, "in-a")
    g.connect(rustLayer, "out-image", albedo, "in-b")

    g.connect(height, "out-image", polishRamp, "in-image")
    g.connect(polishRamp, "out-image", roughGrain, "in-a")
    g.connect(microGrain, "out-image", roughGrain, "in-b")
    g.connect(roughGrain, "out-image", roughness, "in-a")
    g.connect(rust, "out-image", roughness, "in-b")

    g.connect(rust, "out-image", metalRaw, "in-image")
    g.connect(metalRaw, "out-image", metalMasked, "in-a")
    g.connect(plate, "out-image", metalMasked, "in-b")
    g.connect(metalMasked, "out-image", metallic, "in-image")

    g.connect(height, "out-image", baseNormal, "in-image")
    g.connect(pitNoise, "out-image", pitMasked, "in-a")
    g.connect(rust, "out-image", pitMasked, "in-b")
    g.connect(pitMasked, "out-image", detailNormal, "in-image")
    g.connect(baseNormal, "out-image", normal, "in-a")
    g.connect(detailNormal, "out-image", normal, "in-b")

    g.connect(height, "out-image", ao, "in-image")

    g.connect(albedo, "out-image", material, "in-albedo")
    g.connect(normal, "out-image", material, "in-normal")
    g.connect(roughness, "out-image", material, "in-roughness")
    g.connect(metallic, "out-image", material, "in-metallic")
    g.connect(ao, "out-image", material, "in-ao")
    // HEIGHT rides the bundle for export; it does not shade the flat preview.
    g.connect(height, "out-image", material, "in-height")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const fantasyButtonSpec: FixtureSpec = {
    name: "Fantasy Button",
    description:
        "A single ornate button as a procedural material: two rounded-box SDFs carve a raised frame + recessed face, " +
        "warped noise + curvature drive a rust mask, and gloss comes from a roughness map (polished band, matte face, " +
        "matte rust) instead of a painted-on highlight. Albedo / Normal / Roughness / Metallic -> Material -> Preview.",
    outputPath: "fixtures/fantasy-button.mage",
    build: buildFantasyButton,
}
