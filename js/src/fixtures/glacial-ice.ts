// The NonUniformBlur showcase: a Perlin field drives the blur radius over a
// voronoi F2-F1 crack pattern, so cracks are crisp in some regions and soft in
// others (mixed-age glacier fractures), which a uniform Blur can't do.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildGlacialIce(): DocumentGraph {
    const g = new FixtureBuilder()

    // Bright plate centres, dark crack lines.
    const cells = g.addNode({
        type: "noise",
        x: 100,
        y: 100,
        label: "Cracks",
        params: {
            type: "voronoi",
            voronoiMode: "f2-f1",
            scale: 7,
            scaleY: 7,
            octaves: 1,
            persistence: 0.5,
            seed: 41,
        },
    })

    // Bright = full blur, dark = none. Low frequency, so the soft / crisp
    // transition is gradual, not patchy.
    const radiusMap = g.addNode({
        type: "noise",
        x: 100,
        y: 380,
        label: "Softness Map",
        params: {
            type: "perlin",
            scale: 4,
            scaleY: 4,
            seed: 13,
            octaves: 3,
            persistence: 0.55,
        },
    })

    // Peaks at 10 px where the radius map is 1.
    const softCracks = g.addNode({
        type: "nonUniformBlur",
        x: 460,
        y: 200,
        label: "Mixed-age Cracks",
        params: {
            maxRadius: 10,
            intensity: 1,
        },
    })

    // The blur shifts the range; restoring [0, 1] makes the threshold reliable.
    const normalize = g.addNode({
        type: "autoLevels",
        x: 820,
        y: 200,
        label: "Normalize",
        params: {
            mode: "luminance",
        },
    })

    // 0.45 is about where the cracks land after normalisation; a soft contrast,
    // since hard cuts look cartoonish on ice.
    const mask = g.addNode({
        type: "histogramScan",
        x: 1180,
        y: 200,
        label: "Ice Mask",
        params: {
            position: 0.45,
            contrast: 0.5,
        },
    })

    // Asymmetric stops keep the cracks narrow (0-0.35) and the ice dominant.
    const ramp = g.addNode({
        type: "gradientMap",
        x: 1540,
        y: 80,
        label: "Ice Ramp",
        params: {
            colors: [
                { position: 0.00, color: "#0a2030" },
                { position: 0.35, color: "#3a6080" },
                { position: 0.65, color: "#a8c8d8" },
                { position: 1.00, color: "#e8f0f4" },
            ],
        },
    })

    // Rounded crack ridges, not hard cuts.
    const soft = g.addNode({
        type: "blur",
        x: 1540,
        y: 320,
        label: "Soft Surface",
        params: {
            radius: 3,
            quality: "medium",
        },
    })

    const surface = g.addNode({
        type: "normalMap",
        x: 1900,
        y: 320,
        label: "Surface",
        params: {
            strength: 1.8,
            flipY: false,
        },
    })

    const material = g.addNode({
        type: "material",
        x: 2260,
        y: 220,
        label: "Glacial Ice",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 2580,
        y: 220,
        label: "Preview",
    })

    g.connect(cells, "out-image", softCracks, "in-image")
    g.connect(radiusMap, "out-image", softCracks, "in-map")
    g.connect(softCracks, "out-image", normalize, "in-image")
    g.connect(normalize, "out-image", mask, "in-image")
    g.connect(mask, "out-image", ramp, "in-image")
    g.connect(mask, "out-image", soft, "in-image")
    g.connect(soft, "out-image", surface, "in-image")
    g.connect(ramp, "out-image", material, "in-albedo")
    g.connect(surface, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const glacialIceSpec: FixtureSpec = {
    name: "Glacial Ice",
    description: "Third Phase 3 demo: voronoi(F2-F1) cells + perlin radius map -> NonUniformBlur -> AutoLevels -> HistogramScan -> [GradientMap ice albedo] + [Blur -> NormalMap]. The NonUniformBlur showcase: variable-softness cracks for the mixed-age glacier look.",
    outputPath: "fixtures/glacial-ice.mage",
    build: buildGlacialIce,
}
