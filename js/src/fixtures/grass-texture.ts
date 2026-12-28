// Grass blades from anisotropic noise alone (scaleY != scale): high X
// frequency, low Y, so every feature is tall and thin. SD nodes only.
//
// What doesn't work, so nobody re-walks it: voronoi as a SlopeBlur slope gives
// cellular streaks (stone, not grass); DirectionalWarp on isotropic noise
// displaces blobs but cannot elongate them; a gradient slope into SlopeBlur
// gives uniform parallel motion-blur streaks.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildGrassTexture(): DocumentGraph {
    const g = new FixtureBuilder()

    // scale 40 is ~13 px per blade at 512 px; scaleY 3 is ~170 px of vertical
    // coherence. That 13:170 aspect is what reads as a blade.
    const blades = g.addNode({
        type: "noise",
        x: 100,
        y: 200,
        label: "Blades",
        params: {
            type: "perlin",
            scale: 40,
            scaleY: 3,
            seed: 3,
            octaves: 3,
            persistence: 0.55,
        },
    })

    const colorize = g.addNode({
        type: "gradientMap",
        x: 460,
        y: 100,
        label: "Green Ramp",
        params: {
            colors: [
                { position: 0.0, color: "#0a1505" },
                { position: 0.4, color: "#1f3d18" },
                { position: 0.75, color: "#3a6028" },
                { position: 1.0, color: "#6e8f3a" },
            ],
        },
    })

    const surface = g.addNode({
        type: "normalMap",
        x: 460,
        y: 320,
        label: "Surface",
        params: {
            strength: 1.4,
            flipY: false,
        },
    })

    const material = g.addNode({
        type: "material",
        x: 820,
        y: 200,
        label: "Grass Material",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 1140,
        y: 160,
        label: "Preview",
    })

    g.connect(blades, "out-image", colorize, "in-image")
    g.connect(blades, "out-image", surface, "in-image")
    g.connect(colorize, "out-image", material, "in-albedo")
    g.connect(surface, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const grassTextureSpec: FixtureSpec = {
    name: "Grass Texture",
    description: "Procedural grass: anisotropic Perlin (scale 40, scaleY 3) -> green ramp + normal -> Material -> Material Preview",
    outputPath: "fixtures/grass-texture.mage",
    build: buildGrassTexture,
}
