// The SD veined-marble recipe: DirectionalWarp + MultiDirectionalWarp +
// AutoLevels. The surface is flat; the veins are colour, with a slight recess
// from the normal map.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildMarble(): DocumentGraph {
    const g = new FixtureBuilder()

    const base = g.addNode({
        type: "noise",
        x: 100,
        y: 200,
        label: "Base",
        params: {
            type: "perlin",
            scale: 3,
            scaleY: 3,
            seed: 23,
            octaves: 5,
            persistence: 0.55,
        },
    })

    // Self-warp: each pixel moves in proportion to its own brightness.
    const swirl = g.addNode({
        type: "directionalWarp",
        x: 460,
        y: 200,
        label: "Swirl",
        params: {
            angle: 45,
            intensity: 40,
        },
    })

    // Stacked passes 120° apart make Y-shaped branches; a single
    // DirectionalWarp can shear but not branch.
    const bifurcate = g.addNode({
        type: "multiDirectionalWarp",
        x: 820,
        y: 200,
        label: "Bifurcate",
        params: {
            count: 3,
            intensity: 12,
            angleOffset: 30,
        },
    })

    // The stacked warps narrow the range; restoring [0, 1] puts the threshold
    // where expected.
    const normalize = g.addNode({
        type: "autoLevels",
        x: 1180,
        y: 200,
        label: "Normalize",
        params: {
            mode: "luminance",
        },
    })

    // After normalisation the dark band is the veins; a soft contrast, since a
    // binary mask gives comic-book veins.
    const veins = g.addNode({
        type: "histogramScan",
        x: 1540,
        y: 200,
        label: "Vein Mask",
        params: {
            position: 0.42,
            contrast: 0.4,
        },
    })

    // Asymmetric stops keep the veins narrow (0-0.25) and the matrix dominant.
    const ramp = g.addNode({
        type: "gradientMap",
        x: 1900,
        y: 80,
        label: "Marble Ramp",
        params: {
            colors: [
                { position: 0.00, color: "#1a1612" },
                { position: 0.25, color: "#3a352c" },
                { position: 0.55, color: "#d8d2c4" },
                { position: 1.00, color: "#f4f0e8" },
            ],
        },
    })

    // Veins are slightly recessed, with smooth edges.
    const soft = g.addNode({
        type: "blur",
        x: 1900,
        y: 320,
        label: "Soft Veins",
        params: {
            radius: 4,
            quality: "medium",
        },
    })

    // Marble is mostly flat: just enough relief to catch the light.
    const surface = g.addNode({
        type: "normalMap",
        x: 2260,
        y: 320,
        label: "Surface",
        params: {
            strength: 0.7,
            flipY: false,
        },
    })

    const material = g.addNode({
        type: "material",
        x: 2620,
        y: 220,
        label: "Marble",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 2940,
        y: 220,
        label: "Preview",
    })

    g.connect(base, "out-image", swirl, "in-image")
    g.connect(base, "out-image", swirl, "in-intensity")
    g.connect(swirl, "out-image", bifurcate, "in-image")
    g.connect(swirl, "out-image", bifurcate, "in-map")
    g.connect(bifurcate, "out-image", normalize, "in-image")
    g.connect(normalize, "out-image", veins, "in-image")
    g.connect(veins, "out-image", ramp, "in-image")
    g.connect(veins, "out-image", soft, "in-image")
    g.connect(soft, "out-image", surface, "in-image")
    g.connect(ramp, "out-image", material, "in-albedo")
    g.connect(surface, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const marbleSpec: FixtureSpec = {
    name: "Marble",
    description: "First Phase 3 demo: noise -> DirectionalWarp -> MultiDirectionalWarp -> AutoLevels -> HistogramScan -> [GradientMap albedo] + [Blur -> NormalMap]. Exercises every P3 hero piece for the canonical SD veined-marble recipe.",
    outputPath: "fixtures/marble.mage",
    build: buildMarble,
}
