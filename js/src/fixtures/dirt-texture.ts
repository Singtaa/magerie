// The SD-parity dirt: two FBM layers multiplied, then a self-slope SlopeBlur
// streaks the result along its own gradient for a weathered look without a
// separate height map. SD nodes only.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildDirtTexture(): DocumentGraph {
    const g = new FixtureBuilder()

    // Different seeds and scales: multiplied, they break a single octave
    // stack's visible periodicity.
    const baseNoise = g.addNode({
        type: "noise",
        x: 100,
        y: 100,
        label: "Base",
        params: {
            type: "perlin",
            scale: 8,
            seed: 1,
            octaves: 5,
            persistence: 0.55,
        },
    })

    const grungeNoise = g.addNode({
        type: "noise",
        x: 100,
        y: 360,
        label: "Grunge",
        params: {
            type: "perlin",
            scale: 24,
            seed: 7,
            octaves: 3,
            persistence: 0.6,
        },
    })

    const combined = g.addNode({
        type: "blend",
        x: 460,
        y: 230,
        label: "Combine",
        params: {
            mode: "multiply",
            opacity: 1.0,
        },
    })

    // Mode "blur" (mean) is SD's weathered default; "max" looks molten.
    const weather = g.addNode({
        type: "slopeBlur",
        x: 800,
        y: 230,
        label: "Weather",
        params: {
            intensity: 18,
            samples: 24,
            mode: "blur",
        },
    })

    // A slightly desaturated highlight keeps it dirt rather than mud or sand.
    const colorize = g.addNode({
        type: "gradientMap",
        x: 1140,
        y: 130,
        label: "Brown Ramp",
        params: {
            colors: [
                { position: 0.0, color: "#1a0e08" },
                { position: 0.35, color: "#3a2317" },
                { position: 0.7, color: "#6b4528" },
                { position: 1.0, color: "#a17048" },
            ],
        },
    })

    // Punchy, so dragging the preview light shows real relief.
    const surface = g.addNode({
        type: "normalMap",
        x: 1140,
        y: 360,
        label: "Surface",
        params: {
            strength: 2.0,
            flipY: false,
        },
    })

    const material = g.addNode({
        type: "material",
        x: 1500,
        y: 230,
        label: "Dirt Material",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 1820,
        y: 200,
        label: "Preview",
    })

    g.connect(baseNoise, "out-image", combined, "in-a")
    g.connect(grungeNoise, "out-image", combined, "in-b")
    g.connect(combined, "out-image", weather, "in-image")
    g.connect(combined, "out-image", weather, "in-slope")
    g.connect(weather, "out-image", colorize, "in-image")
    g.connect(weather, "out-image", surface, "in-image")
    g.connect(colorize, "out-image", material, "in-albedo")
    g.connect(surface, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const dirtTextureSpec: FixtureSpec = {
    name: "Dirt Texture",
    description: "Procedural dirt: two FBM Perlin layers -> multiply -> SlopeBlur -> gradient-map + normal-map -> Material -> Material Preview",
    outputPath: "fixtures/dirt-texture.mage",
    build: buildDirtTexture,
}
